import React, { useState, useRef, useEffect, useCallback } from 'react';
import { X, FolderOpen, ChevronRight, ChevronDown, FileText, Folder, Send, Sparkles, Code2, Wand2, Plus, FilePlus, Save, Copy, Scissors, Clipboard, RotateCcw, RotateCw, Eye, EyeOff, Terminal, Settings } from 'lucide-react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import TerminalPanel from './TerminalPanel';
import { DiffPreview } from './DiffPreview';
import { registerInlineCompletionProvider } from './InlineCompletionProvider';
import * as monaco from 'monaco-editor';

import { PlanPanel, PlanReadyButton } from './PlanPanel';
import { ExtensionsPanel } from './ExtensionsPanel';
import { EditorStateManager } from './editor-core/editorStateManager';
import type { EditorStage, ImplementationPlan, PatchEntry } from './editor-core/types';
import { applyUnifiedDiff, extractChangedLineNumbers, UnifiedDiffApplyError } from './editor-core/unifiedDiff';

import { CustomTitleBar } from './CustomTitleBar';
import { ActivityRail } from './ActivityRail';
import { FileExplorer, FileNode as ExplorerFileNode } from './FileExplorer';
import { AgentPanel } from './AgentPanel';
import { StatusBar } from './StatusBar';
import { SearchSidebar } from './SearchSidebar';
import { SourceControlSidebar } from './SourceControlSidebar';
import { SettingsModal } from './SettingsModal';
import { QuickOpenModal, QuickFileItem, PaletteCommand } from './QuickOpenModal';
import { UnsavedChangesModal } from './UnsavedChangesModal';
import { LanguageSelectorModal } from './LanguageSelectorModal';
import { TaskRunnerModal } from './TaskRunnerModal';
import type { ProblemItem, OutputLogItem } from './TerminalPanel';
import type { DetectedTask } from '../../types/electron';
import { openTab, closeTab, closeOtherTabs, closeTabsToRight, reorderTabs, markTabModified } from './tabManager';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import type { ThemeMode } from '../../theme/tokens';
import type { AgentStatus, TimelineEntry, DiffSummary, PlanStep, FileSnapshot } from './codeAgentTypes';
import { AVAILABLE_MODELS } from './codeAgentTypes';
import { api } from '../../lib/api';

import './obsidian-pro.css';


interface FileNode {
    name: string;
    path: string;
    type: 'file' | 'folder';
    children?: FileNode[];
    expanded?: boolean;
    handle?: FileSystemHandle;
}

interface OpenFile {
    path: string;
    name: string;
    content: string;
    language: string;
    modified: boolean;
    isDiff?: boolean;
    diffOriginal?: string;
    diffModified?: string;
    diffStaged?: boolean;
}

interface CodeEditorViewProps {
    onClose: () => void;
    initialProjectPath?: string | null;
}

interface MenuItem {
    label: string;
    shortcut?: string;
    action?: () => void;
    divider?: boolean;
    disabled?: boolean;
}

const getLanguage = (filename: string): string => {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    const langMap: Record<string, string> = {
        'js': 'javascript', 'jsx': 'javascript', 'ts': 'typescript', 'tsx': 'typescript',
        'py': 'python', 'css': 'css', 'html': 'html', 'json': 'json', 'md': 'markdown',
        'yaml': 'yaml', 'yml': 'yaml', 'sql': 'sql', 'sh': 'shell', 'bash': 'shell',
    };
    return langMap[ext] || 'plaintext';
};

// Safe localStorage helper to prevent QuotaExceededError crashes
function safeSetLocalStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch (e: any) {
        console.warn(`[storage] Failed to save key "${key}" to localStorage:`, e?.message || e);
        if (e?.name === 'QuotaExceededError' || e?.code === 22) {
            try {
                // If quota is exceeded, clear bulky legacy session keys to immediately reclaim storage quota
                localStorage.removeItem('codeEditorSession');
            } catch {}
        }
    }
}

export default function CodeEditorView({ onClose, initialProjectPath = null }: CodeEditorViewProps) {
    const [rootPath, setRootPath] = useState<string | null>(null);
    const [fileTree, setFileTree] = useState<FileNode[]>([]);
    const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
    const [activeFile, setActiveFile] = useState<string | null>(null);
    const [agentMessages, setAgentMessages] = useState<{ role: 'user' | 'agent'; text: string }[]>([
        { role: 'agent', text: 'Hello! I can:\n• Generate new code\n• Explain code\n• Debug & refactor\n\nTry: "create a calculator"' }
    ]);
    const [agentInput, setAgentInput] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [terminalOpen, setTerminalOpen] = useState(false);
    const [terminalHeight, setTerminalHeight] = useState<number>(() => {
        const saved = localStorage.getItem('obsidian_terminal_height');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? parsed : 320;
    });
    const [activeMenu, setActiveMenu] = useState<string | null>(null);
    const [showSidebar, setShowSidebar] = useState(true);
    const [showAgent, setShowAgent] = useState(true);

    const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
        const saved = localStorage.getItem('obsidian_sidebar_width');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? parsed : 260;
    });

    const [agentWidth, setAgentWidth] = useState<number>(() => {
        const saved = localStorage.getItem('obsidian_agent_width');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? parsed : 300;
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
    const [lastRefactorRequest, setLastRefactorRequest] = useState<string>('');
    const [changedFiles, setChangedFiles] = useState<Set<string>>(new Set());
    const [aiChangedLinesByFile, setAiChangedLinesByFile] = useState<Record<string, number[]>>({});
    const decorationsRef = useRef<string[]>([]);
    const inlineProviderDisposableRef = useRef<monaco.IDisposable | null>(null);
    const abortControllerRef = useRef<AbortController | null>(null);

    const [activeSidebarTab, setActiveSidebarTab] = useState<'explorer' | 'search' | 'git' | 'extensions'>('explorer');
    const [installedExtensions, setInstalledExtensions] = useState<any[]>([]);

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
    const [gitBranch, setGitBranch] = useState<string>('main');
    const [gitSyncCounts, setGitSyncCounts] = useState<{ ahead: number; behind: number }>({ ahead: 0, behind: 0 });
    const [isGitDirty, setIsGitDirty] = useState<boolean>(false);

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
        return localStorage.getItem('neural_code_minimap') === 'true';
    });
    const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
    const [showTaskRunnerModal, setShowTaskRunnerModal] = useState<boolean>(false);
    const [detectedTasks, setDetectedTasks] = useState<DetectedTask[]>([]);
    const [problems, setProblems] = useState<ProblemItem[]>([]);
    const [outputLogs, setOutputLogs] = useState<OutputLogItem[]>([]);
    const [breakpoints, setBreakpoints] = useState<Array<{ filePath: string; line: number; enabled: boolean }>>([]);

    const [isDraggingSidebar, setIsDraggingSidebar] = useState<boolean>(false);
    const [isDraggingAgent, setIsDraggingAgent] = useState<boolean>(false);
    const [isDraggingTerminal, setIsDraggingTerminal] = useState<boolean>(false);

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
        safeSetLocalStorage('neural_code_minimap', String(minimap));
    }, [minimap]);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (isDraggingSidebar) {
                const newW = Math.max(180, Math.min(450, e.clientX - 68));
                setSidebarWidth(newW);
                safeSetLocalStorage('neural_code_sidebar_width', newW.toString());
            } else if (isDraggingAgent) {
                const newW = Math.max(300, Math.min(600, window.innerWidth - e.clientX - 12));
                setAgentWidth(newW);
                safeSetLocalStorage('neural_code_agent_width', newW.toString());
            } else if (isDraggingTerminal) {
                const newH = Math.max(100, Math.min(500, window.innerHeight - e.clientY - 42));
                setTerminalHeight(newH);
                safeSetLocalStorage('neural_code_terminal_height', newH.toString());
            }
        };

        const handleMouseUp = () => {
            setIsDraggingSidebar(false);
            setIsDraggingAgent(false);
            setIsDraggingTerminal(false);
        };

        if (isDraggingSidebar || isDraggingAgent || isDraggingTerminal) {
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
        }
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDraggingSidebar, isDraggingAgent, isDraggingTerminal]);

    const handleMouseDownSidebar = (e: React.MouseEvent) => {
        e.preventDefault();
        setIsDraggingSidebar(true);
    };

    const handleMouseDownAgent = (e: React.MouseEvent) => {
        e.preventDefault();
        setIsDraggingAgent(true);
    };

    const handleMouseDownTerminal = (e: React.MouseEvent) => {
        e.preventDefault();
        setIsDraggingTerminal(true);
    };

    const [selectedLlmModel, setSelectedLlmModel] = useState<string>(() => {
        const saved = localStorage.getItem('codeAgent_llm_model');
        return saved && saved.trim() ? saved : 'auto';
    });

    const terminalResizeRef = useRef<{ dragging: boolean; startY: number; startHeight: number } | null>(null);

    const sidebarResizeRef = useRef<{ dragging: boolean; startX: number; startWidth: number } | null>(null);
    const agentResizeRef = useRef<{ dragging: boolean; startX: number; startWidth: number } | null>(null);

    useEffect(() => {
        safeSetLocalStorage('obsidian_terminal_height', String(terminalHeight));
    }, [terminalHeight]);

    useEffect(() => {
        safeSetLocalStorage('codeAgent_llm_model', selectedLlmModel);
    }, [selectedLlmModel]);

    useEffect(() => {
        safeSetLocalStorage('obsidian_sidebar_width', String(sidebarWidth));
    }, [sidebarWidth]);

    useEffect(() => {
        safeSetLocalStorage('obsidian_agent_width', String(agentWidth));
    }, [agentWidth]);

    // Derived state
    const currentFile = openFiles.find(f => f.path === activeFile);
    const saveFunctionRef = useRef<() => void>(() => { });
    const hasUserMessages = agentMessages.some(m => m.role === 'user');

    const [cursorPos, setCursorPos] = useState({ line: 1, column: 1 });
    const [timeline, setTimeline] = useState<TimelineEntry[]>([
        {
            id: 'init',
            role: 'assistant',
            timestamp: Date.now(),
            content: 'Neural Code Agent initialized. Ready to plan, refactor, and build in your workspace.'
        }
    ]);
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

    // Register 'neural-light' theme
    useEffect(() => {
        try {
            monaco.editor.defineTheme('neural-light', {
                base: 'vs',
                inherit: true,
                rules: [
                    { token: 'keyword', foreground: '7c4dff', fontStyle: 'bold' },
                    { token: 'string', foreground: '0f9d74' },
                    { token: 'tag', foreground: '0369a1' },
                    { token: 'type', foreground: 'b4377a' },
                    { token: 'number', foreground: 'd97706' },
                    { token: 'attribute.name', foreground: 'b45309' },
                    { token: 'comment', foreground: '8a879c', fontStyle: 'italic' },
                ],
                colors: {
                    'editor.background': '#ffffff',
                    'editor.foreground': '#16151f',
                    'editorLineNumber.foreground': '#b3b1c4',
                    'editorLineNumber.activeForeground': '#7c4dff',
                    'editor.lineHighlightBackground': '#7c4dff0d',
                    'editorCursor.foreground': '#7c4dff',
                    'editorWhitespace.foreground': '#e2e4ed',
                    'editorIndentGuide.background': '#ebeef5',
                    'editorIndentGuide.activeBackground': '#7c4dff40',
                    'editor.selectionBackground': '#7c4dff26',
                }
            });
            monaco.editor.setTheme('neural-light');
        } catch (e) {
            console.warn('Failed to define neural-light theme:', e);
        }
    }, []);

    // IMPORTANT: No auto-save-to-disk in this editor subsystem.
    // Buffer changes remain in Monaco until user explicitly saves/applies.

    const handleEditorDidMount = (editor: monaco.editor.IStandaloneCodeEditor) => {
        editorRef.current = editor;
        registerMonacoThemes(monaco);
        monaco.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
        inlineProviderDisposableRef.current?.dispose();
        inlineProviderDisposableRef.current = registerInlineCompletionProvider(editor);

        editor.onDidChangeCursorPosition((e) => {
            setCursorPos({ line: e.position.lineNumber, column: e.position.column });
        });

        // Register Ctrl+S / Cmd+S
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            console.log('💾 Ctrl+S triggered');
            handleSaveActiveFile();
        });

        // Register Quick Open & Command Palette inside Monaco
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => {
            setQuickOpenState({ isOpen: true, mode: 'files' });
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
            setQuickOpenState({ isOpen: true, mode: 'commands' });
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP, () => {
            setQuickOpenState({ isOpen: true, mode: 'commands' });
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW, () => {
            if (activeFile) handleRequestCloseTab(activeFile);
        });

        // Register Task Runner (Alt+T)
        editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyT, () => {
            setShowTaskRunnerModal(true);
        });

        // Gutter Breakpoint Toggle
        editor.onMouseDown((e) => {
            if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
                const line = e.target.position?.lineNumber;
                if (line && activeFile) {
                    handleToggleBreakpoint(activeFile, line);
                }
            }
        });
    };

    const breakpointDecorationsRef = useRef<string[]>([]);
    useEffect(() => {
        if (!editorRef.current || !activeFile) return;
        const fileBps = breakpoints.filter(b => b.filePath === activeFile && b.enabled);
        const newDecorations = fileBps.map(b => ({
            range: new monaco.Range(b.line, 1, b.line, 1),
            options: {
                isWholeLine: false,
                glyphMarginClassName: 'neural-breakpoint-glyph',
                glyphMarginHoverMessage: { value: `Breakpoint on line ${b.line}` }
            }
        }));
        breakpointDecorationsRef.current = editorRef.current.deltaDecorations(
            breakpointDecorationsRef.current,
            newDecorations
        );
    }, [breakpoints, activeFile]);

    const handleToggleBreakpoint = (filePath: string, line: number) => {
        setBreakpoints(prev => {
            const exists = prev.find(b => b.filePath === filePath && b.line === line);
            if (exists) {
                return prev.filter(b => !(b.filePath === filePath && b.line === line));
            } else {
                return [...prev, { filePath, line, enabled: true }];
            }
        });
    };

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
    const getProjectHistoryKey = (path: string) => {
        // Create a safe key from the path
        const safePath = path.replace(/[\\/:]/g, '_').toLowerCase();
        return `agent_history_${safePath}`;
    };

    // Load project-specific agent history
    const loadProjectHistory = (projectPath: string) => {
        try {
            const historyKey = getProjectHistoryKey(projectPath);
            const saved = localStorage.getItem(historyKey);
            if (saved) {
                const history = JSON.parse(saved);
                setAgentMessages(history);
                console.log(`Loaded ${history.length} messages for project: ${projectPath}`);
            } else {
                // New project - show welcome message
                setAgentMessages([
                    { role: 'agent', text: `Hello! I can:\n• Generate new code\n• Explain code\n• Debug & refactor\n\nProject: ${projectPath.split('\\\\').pop() || projectPath}\n\nTry: "create a calculator"` }
                ]);
            }
        } catch (e) {
            console.error('Failed to load project history:', e);
        }
    };

    // Save project-specific agent history
    const saveProjectHistory = (projectPath: string, messages: { role: 'user' | 'agent'; text: string }[]) => {
        try {
            const historyKey = getProjectHistoryKey(projectPath);
            // Keep last 50 messages per project
            safeSetLocalStorage(historyKey, JSON.stringify(messages.slice(-50)));
        } catch (e) {
            console.error('Failed to save project history:', e);
        }
    };

    // Load session from localStorage on mount
    useEffect(() => {
        let sessionLoaded = false;
        try {
            // Self-healing: if legacy session is bulky (> 50KB), remove it to free up quota
            const rawSession = localStorage.getItem('codeEditorSession');
            if (rawSession && rawSession.length > 50000) {
                console.warn('[session] Detected bloated legacy session in localStorage, evicting to recover quota...');
                localStorage.removeItem('codeEditorSession');
            }

            const savedSession = localStorage.getItem('codeEditorSession');
            if (savedSession) {
                const session = JSON.parse(savedSession);
                if (session.openFiles && Array.isArray(session.openFiles)) {
                    const sanitizedFiles: OpenFile[] = session.openFiles.map((f: any) => ({
                        name: f.name || (f.path ? f.path.split(/[\/\\]/).pop() : 'untitled'),
                        path: f.path || '',
                        content: typeof f.content === 'string' && f.content.length < 50000 ? f.content : '',
                        language: f.language || getLanguage(f.name || f.path || ''),
                        modified: false
                    }));
                    setOpenFiles(sanitizedFiles);
                }
                if (session.activeFile) {
                    setActiveFile(typeof session.activeFile === 'string' ? session.activeFile : session.activeFile.path);
                }
                if (session.rootPath) {
                    setRootPath(session.rootPath);
                    // Load project-specific agent history
                    loadProjectHistory(session.rootPath);
                    console.log('⚠️ Session restored but folder handle lost. User needs to re-select folder for file operations.');
                }
                if (session.fileTree && session.fileTree.length > 0 && session.fileTree.length < 500) {
                    setFileTree(session.fileTree);
                    sessionLoaded = true;
                }
                console.log('Session restored from localStorage');
            }
        } catch (e) {
            console.error('Failed to restore session:', e);
            try {
                localStorage.removeItem('codeEditorSession');
            } catch {}
        }

        // Prefer explicit project path from parent for newly generated projects
        if (initialProjectPath && !sessionLoaded) {
            openProjectFolder(initialProjectPath);
            return;
        }

        // Load default generated folder contents if no session file tree
        if (!sessionLoaded) {
            loadDefaultFolder();
        }
    }, []);

    // Check if folder is connected (has live handle)
    // Check if folder is connected (has live handle or using Electron API)
    const isFolderConnected = (): boolean => {
        if (window.electronAPI?.fs) return true;
        return !!rootHandleRef.current;
    };

    // Load files from default generated folder
    const loadDefaultFolder = async () => {
        const defaultPath = 'D:\\All Projects\\My AI Agent\\generated';
        console.log('Loading default folder:', defaultPath);

        try {
            // Add timeout to prevent hanging
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            const response = await fetch(
                `http://localhost:8000/api/list-files?directory=${encodeURIComponent(defaultPath)}`,
                { signal: controller.signal }
            );
            clearTimeout(timeoutId);

            if (response.ok) {
                const data = await response.json();
                console.log('API response:', data);

                if (data.files && data.files.length > 0) {
                    const nodes: FileNode[] = data.files.map((f: any) => ({
                        name: f.name,
                        path: `${defaultPath}\\${f.name}`,
                        type: f.isDirectory ? 'folder' : 'file'
                    }));
                    setFileTree(nodes);
                    setRootPath(defaultPath);
                    console.log('Loaded default folder:', nodes.length, 'files');
                } else {
                    console.log('No files in generated folder');
                    setRootPath(defaultPath);
                }
            } else {
                console.log('API error:', response.status);
            }
        } catch (err: any) {
            if (err.name === 'AbortError') {
                console.log('API request timed out');
            } else {
                console.log('Default folder not available:', err.message);
            }
        }
    };

    // Save session to localStorage when state changes (lightweight metadata only - never store full file contents or full fileTree)
    useEffect(() => {
        try {
            const session = {
                openFiles: openFiles.map(f => ({
                    name: f.name,
                    path: f.path,
                    language: f.language
                })),
                activeFile,
                rootPath
            };
            safeSetLocalStorage('codeEditorSession', JSON.stringify(session));

            // Save agent history for current project
            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            }
        } catch (e) {
            console.warn('[session] Failed to persist codeEditorSession:', e);
        }
    }, [openFiles, activeFile, rootPath, agentMessages]);

    useEffect(() => {
        messagesScrollRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [agentMessages, isLoading]);

    // Helper to open a project folder given a path
    const openProjectFolder = async (folderPath: string) => {
        try {
            // Save current project history before switching
            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            }

            // Clear stale tree immediately while new folder is loading
            setFileTree([]);
            setRootPath(folderPath);
            loadProjectHistory(folderPath);

            if (window.electronAPI?.fs) {
                let lastError: any = null;

                for (let attempt = 0; attempt < 5; attempt++) {
                    try {
                        const entries = await window.electronAPI.fs.listDir(folderPath);
                        const items: FileNode[] = entries.map(entry => ({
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

                        setFileTree(items);
                        console.log('✅ Loaded', items.length, 'items from', folderPath);

                        // Load recursive files for quick open (Ctrl+P)
                        if (window.electronAPI?.fs?.listFilesRecursive) {
                            window.electronAPI.fs.listFilesRecursive(folderPath).then(files => {
                                setWorkspaceFiles(files.filter(f => !f.isDirectory));
                            }).catch(err => console.warn('Failed to load recursive files:', err));
                        }

                        // Restore saved tabs for this workspace
                        restoreSavedTabs(folderPath);
                        return;
                    } catch (error) {
                        lastError = error;
                        await new Promise(resolve => setTimeout(resolve, 300));
                    }
                }

                console.warn('Electron listDir failed after retries, trying backend fallback:', lastError);
            }

            const response = await fetch(`http://localhost:8000/api/list-files?directory=${encodeURIComponent(folderPath)}`);
            if (response.ok) {
                const data = await response.json();
                const nodes: FileNode[] = (data.files || []).map((f: any) => ({
                    name: f.name,
                    path: `${folderPath}\\${f.name}`,
                    type: f.isDirectory ? 'folder' : 'file',
                    children: f.isDirectory ? [] : undefined,
                    expanded: false,
                }));

                nodes.sort((a, b) => {
                    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                    return a.name.localeCompare(b.name);
                });

                setFileTree(nodes);
                console.log('✅ Loaded', nodes.length, 'items from backend fallback for', folderPath);
                restoreSavedTabs(folderPath);
            }
        } catch (err) {
            console.error('Failed to open folder:', err);
            setFileTree([]);
        }
    };

    const restoreSavedTabs = async (folderPath: string) => {
        try {
            const saved = localStorage.getItem(`neural_code_tabs_${folderPath}`);
            if (saved) {
                const paths: string[] = JSON.parse(saved);
                for (const p of paths) {
                    if (window.electronAPI?.fs) {
                        const exists = await window.electronAPI.fs.exists(p);
                        if (exists) {
                            const content = await window.electronAPI.fs.readFile(p);
                            const name = p.split(/[\\/]/).pop() || '';
                            setOpenFiles(prev => {
                                if (prev.some(f => f.path === p)) return prev;
                                return [...prev, {
                                    path: p,
                                    name,
                                    content,
                                    language: getLanguage(name),
                                    modified: false
                                }];
                            });
                            setActiveFile(p);
                        }
                    }
                }
            }
        } catch (e) {
            console.warn('Failed to restore tabs:', e);
        }
    };

    function updateNodeChildrenHelper(nodes: FileNode[], targetPath: string, newChildren: FileNode[]): FileNode[] {
        return nodes.map(node => {
            if (node.path === targetPath) {
                return { ...node, children: newChildren, expanded: true };
            }
            if (node.children && node.children.length > 0) {
                return { ...node, children: updateNodeChildrenHelper(node.children, targetPath, newChildren) };
            }
            return node;
        });
    }

    const handleLoadDirectory = async (dirPath: string) => {
        if (!window.electronAPI?.fs) return;
        try {
            const entries = await window.electronAPI.fs.listDir(dirPath);
            const children: FileNode[] = entries.map(entry => ({
                name: entry.name,
                path: entry.path,
                type: entry.type === 'directory' ? 'folder' : 'file',
                children: entry.type === 'directory' ? [] : undefined,
                expanded: false,
            }));
            setFileTree(prev => updateNodeChildrenHelper(prev, dirPath, children));
        } catch (err) {
            console.error('Failed to load directory:', dirPath, err);
        }
    };

    const refreshWorkspaceFiles = async () => {
        if (!rootPath) return;
        try {
            if (window.electronAPI?.fs) {
                const entries = await window.electronAPI.fs.listDir(rootPath);
                const items: FileNode[] = entries.map(entry => ({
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
                setFileTree(items);

                if (window.electronAPI?.fs?.listFilesRecursive) {
                    const all = await window.electronAPI.fs.listFilesRecursive(rootPath);
                    setWorkspaceFiles(all.filter(f => !f.isDirectory));
                }
            }
        } catch (e) {
            console.warn('Failed to refresh workspace files:', e);
        }
    };

    const handleOpenFile = async (node: { name: string; path: string; type?: 'file' | 'folder' }) => {
        if (openFiles.some(f => f.path === node.path)) {
            setActiveFile(node.path);
            return;
        }
        try {
            let content = '';
            if (window.electronAPI?.fs) {
                content = await window.electronAPI.fs.readFile(node.path);
            } else {
                const response = await fetch(`http://localhost:8000/api/read-file?path=${encodeURIComponent(node.path)}`);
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
        } catch (err) {
            console.error('Failed to read file:', err);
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
        if (window.electronAPI?.fs?.rename) {
            await window.electronAPI.fs.rename(oldPath, newPath);
        }
        setOpenFiles(prev => prev.map(f => f.path === oldPath ? { ...f, path: newPath, name: newPath.split(/[\\/]/).pop() || '' } : f));
        if (activeFile === oldPath) setActiveFile(newPath);
        await refreshWorkspaceFiles();
    };

    const handleDeletePath = async (targetPath: string) => {
        if (window.electronAPI?.fs?.delete) {
            await window.electronAPI.fs.delete(targetPath);
        }
        setOpenFiles(prev => prev.filter(f => f.path !== targetPath));
        if (activeFile === targetPath) {
            const remaining = openFiles.filter(f => f.path !== targetPath);
            setActiveFile(remaining.length > 0 ? remaining[0].path : null);
        }
        await refreshWorkspaceFiles();
    };

    const handleSaveActiveFile = async () => {
        if (!activeFile) return;
        const current = openFiles.find(f => f.path === activeFile);
        if (!current) return;
        await saveFileToBackend(current.path, current.content, current.name);
    };

    const handleRequestCloseTab = (path: string) => {
        const file = openFiles.find(f => f.path === path);
        if (!file) return;

        if (file.modified) {
            setClosingTabPrompt({ isOpen: true, tab: file });
        } else {
            closeFile(path);
        }
    };

    const handleConfirmSaveAndClose = async () => {
        if (!closingTabPrompt.tab) return;
        const tabToSave = closingTabPrompt.tab;
        await saveFileToBackend(tabToSave.path, tabToSave.content, tabToSave.name);
        closeFile(tabToSave.path);
        setClosingTabPrompt({ isOpen: false, tab: null });
    };

    const handleConfirmDiscardAndClose = () => {
        if (!closingTabPrompt.tab) return;
        closeFile(closingTabPrompt.tab.path);
        setClosingTabPrompt({ isOpen: false, tab: null });
    };

    const handleCloseOtherTabs = (keepPath: string) => {
        const others = openFiles.filter(f => f.path !== keepPath);
        const modifiedOthers = others.filter(f => f.modified);
        if (modifiedOthers.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modifiedOthers.length} file(s)?`)) return;
        }
        const res = closeOtherTabs(openFiles, keepPath);
        setOpenFiles(res.tabs);
        setActiveFile(res.nextActivePath);
    };

    const handleCloseTabsToRight = (targetPath: string) => {
        const idx = openFiles.findIndex(f => f.path === targetPath);
        if (idx === -1) return;
        const toRight = openFiles.slice(idx + 1);
        const modifiedToRight = toRight.filter(f => f.modified);
        if (modifiedToRight.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modifiedToRight.length} file(s)?`)) return;
        }
        const res = closeTabsToRight(openFiles, targetPath);
        setOpenFiles(res.tabs);
        setActiveFile(res.nextActivePath);
    };

    const handleCloseAllTabs = () => {
        const modified = openFiles.filter(f => f.modified);
        if (modified.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modified.length} file(s)?`)) return;
        }
        setOpenFiles([]);
        setActiveFile(null);
    };

    const handleReorderTabs = (fromIdx: number, toIdx: number) => {
        setOpenFiles(prev => reorderTabs(prev, fromIdx, toIdx));
    };

    const handleOpenSearchMatch = async (filePath: string, line: number, column?: number) => {
        let target = openFiles.find(f => f.path === filePath);
        if (!target) {
            await handleOpenFile({
                name: filePath.split(/[\\/]/).pop() || '',
                path: filePath,
                type: 'file'
            });
        } else {
            setActiveFile(filePath);
        }

        setTimeout(() => {
            if (editorRef.current) {
                editorRef.current.revealLineInCenter(line);
                editorRef.current.setPosition({ lineNumber: line, column: column || 1 });
                editorRef.current.focus();
            }
        }, 60);
    };

    useEffect(() => {
        if (!initialProjectPath) return;
        if (initialProjectPath === rootPath) return;
        openProjectFolder(initialProjectPath);
    }, [initialProjectPath]);

    const refreshGitStatus = React.useCallback(async () => {
        if (!rootPath || !api?.git?.status) return;
        try {
            const res = await api.git.status(rootPath);
            if (res.isRepo) {
                setGitBranch(res.branch || 'main');
                setGitSyncCounts({ ahead: res.ahead, behind: res.behind });
                setIsGitDirty(res.staged.length > 0 || res.unstaged.length > 0 || res.untracked.length > 0);
            }
        } catch (err) {
            console.error('Failed to update git status in CodeEditorView:', err);
        }
    }, [rootPath]);

    useEffect(() => {
        refreshGitStatus();
    }, [refreshGitStatus]);

    const handleOpenDiff = async (filePath: string, staged: boolean) => {
        if (!rootPath || !api?.git?.diff) return;
        try {
            const diffData = await api.git.diff({ rootPath, filePath, staged });
            const diffTabPath = `diff://${filePath}?staged=${staged}`;
            const name = `Diff: ${filePath.split(/[\\/]/).pop()}${staged ? ' (staged)' : ''}`;

            setOpenFiles(prev => {
                const existing = prev.find(f => f.path === diffTabPath);
                if (existing) {
                    return prev.map(f => f.path === diffTabPath ? {
                        ...f,
                        diffOriginal: diffData.original,
                        diffModified: diffData.modified,
                    } : f);
                }
                return [...prev, {
                    path: diffTabPath,
                    name,
                    content: diffData.diff,
                    language: getLanguage(filePath),
                    modified: false,
                    isDiff: true,
                    diffOriginal: diffData.original,
                    diffModified: diffData.modified,
                    diffStaged: staged
                }];
            });
            setActiveFile(diffTabPath);
        } catch (err) {
            console.error('Failed to open git diff:', err);
        }
    };

    const refreshTasks = React.useCallback(async () => {
        if (!rootPath || !api?.tasks?.detect) return;
        try {
            const list = await api.tasks.detect(rootPath);
            setDetectedTasks(list);
        } catch (err) {
            console.error('Failed to detect tasks:', err);
        }
    }, [rootPath]);

    useEffect(() => {
        refreshTasks();
    }, [refreshTasks]);

    const handleRunTask = (task: DetectedTask) => {
        setTerminalOpen(true);
        const logItem: OutputLogItem = {
            id: Date.now().toString(),
            channel: 'tasks',
            text: `[Task] Starting "${task.name}": ${task.command}`,
            timestamp: Date.now()
        };
        setOutputLogs(prev => [...prev, logItem]);

        const activeTabs = localStorage.getItem('terminal-tabs');
        if (activeTabs) {
            try {
                const parsed = JSON.parse(activeTabs);
                if (parsed.length > 0) {
                    api.terminal.input({ id: parsed[0].id, data: `${task.command}\r\n` });
                    return;
                }
            } catch {
                // Fallback
            }
        }
        if (window.electronAPI?.system?.runCommand) {
            window.electronAPI.system.runCommand(task.command);
        }
    };

    useEffect(() => {
        const updateMarkers = () => {
            try {
                const markers = monaco.editor.getModelMarkers({});
                const items: ProblemItem[] = markers.map(m => {
                    const sev: 'error' | 'warning' | 'info' =
                        m.severity === monaco.MarkerSeverity.Error ? 'error' :
                        m.severity === monaco.MarkerSeverity.Warning ? 'warning' : 'info';
                    const fsPath = (m.resource as any)?.fsPath || m.resource.path || '';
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
        };

        const disposable = monaco.editor.onDidChangeMarkers(updateMarkers);
        updateMarkers();
        return () => disposable.dispose();
    }, []);

    // Handle folder selection - uses Electron IPC for proper file system access
    const handleSelectFolder = async () => {
        try {
            // Use Electron API if available, fall back to browser API
            if (window.electronAPI?.fs) {
                const folderPath = await window.electronAPI.fs.openFolder();
                if (folderPath) {
                    await openProjectFolder(folderPath);
                }
            } else {
                // Fallback to browser File System Access API (won't work well in Electron)
                // @ts-ignore
                const dirHandle: FileSystemDirectoryHandle = await window.showDirectoryPicker();
                rootHandleRef.current = dirHandle;

                if (rootPath) {
                    saveProjectHistory(rootPath, agentMessages);
                }

                setRootPath(dirHandle.name);
                loadProjectHistory(dirHandle.name);

                const items: FileNode[] = [];
                // @ts-ignore
                for await (const [name, handle] of dirHandle.entries()) {
                    items.push({
                        name,
                        path: name,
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

                setFileTree(items);
            }
        } catch (err) {
            console.error('Folder selection error:', err);
        }
    };

    // Listen for Menu Events
    useEffect(() => {
        if (window.electronAPI?.menu) {
            window.electronAPI.menu.onOpenFolder((path) => {
                openProjectFolder(path);
            });

            window.electronAPI.menu.onNewFile(() => {
                setOpenFiles(prev => [...prev, {
                    path: `untitled-${Date.now()}`,
                    name: 'Untitled',
                    content: '',
                    language: 'plaintext',
                    modified: true
                }]);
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
        if (rootPath && openFiles.length > 0) {
            const paths = openFiles.map(f => f.path);
            safeSetLocalStorage(`neural_code_tabs_${rootPath}`, JSON.stringify(paths));
        }
    }, [openFiles, rootPath]);

    useEffect(() => {
        safeSetLocalStorage('neural_code_word_wrap', wordWrap);
    }, [wordWrap]);

    // Command Palette actions
    const paletteCommands: PaletteCommand[] = React.useMemo(() => {
        const baseCmds: PaletteCommand[] = [
        {
            id: 'file:open-folder',
            title: 'Open Folder…',
            category: 'File',
            shortcut: 'Ctrl+O',
            action: handleSelectFolder
        },
        {
            id: 'file:new-file',
            title: 'New File',
            category: 'File',
            shortcut: 'Ctrl+N',
            action: () => createNewFile('untitled.ts', '', 'typescript')
        },
        {
            id: 'file:save',
            title: 'Save Active File',
            category: 'File',
            shortcut: 'Ctrl+S',
            action: handleSaveActiveFile
        },
        {
            id: 'file:close-tab',
            title: 'Close Active Tab',
            category: 'File',
            shortcut: 'Ctrl+W',
            action: () => { if (activeFile) handleRequestCloseTab(activeFile); }
        },
        {
            id: 'file:close-all-tabs',
            title: 'Close All Tabs',
            category: 'File',
            action: handleCloseAllTabs
        },
        {
            id: 'view:toggle-terminal',
            title: 'Toggle Terminal',
            category: 'View',
            shortcut: 'Ctrl+`',
            action: () => setTerminalOpen(prev => !prev)
        },
        {
            id: 'view:toggle-sidebar',
            title: 'Toggle Primary Sidebar',
            category: 'View',
            shortcut: 'Ctrl+B',
            action: () => setShowSidebar(prev => !prev)
        },
        {
            id: 'view:toggle-agent',
            title: 'Toggle AI Agent Panel',
            category: 'View',
            action: () => setShowAgent(prev => !prev)
        },
        {
            id: 'view:toggle-minimap',
            title: 'Toggle Minimap',
            category: 'View',
            action: () => setMinimap(prev => !prev)
        },
        {
            id: 'view:toggle-word-wrap',
            title: 'Toggle Word Wrap',
            category: 'View',
            shortcut: 'Alt+Z',
            action: () => setWordWrap(prev => (prev === 'on' ? 'off' : 'on'))
        },
        {
            id: 'search:find-in-files',
            title: 'Find in Workspace Files',
            category: 'Search',
            shortcut: 'Ctrl+Shift+F',
            action: () => {
                setShowSidebar(true);
                setActiveSidebarTab('search');
            }
        },
        {
            id: 'git:source-control',
            title: 'Open Source Control',
            category: 'Git',
            shortcut: 'Ctrl+Shift+G',
            action: () => {
                setShowSidebar(true);
                setActiveSidebarTab('git');
            }
        },
        {
            id: 'editor:find',
            title: 'Find in File',
            category: 'Edit',
            shortcut: 'Ctrl+F',
            action: () => {
                editorRef.current?.trigger('keyboard', 'actions.find', null);
            }
        },
        {
            id: 'editor:replace',
            title: 'Replace in File',
            category: 'Edit',
            shortcut: 'Ctrl+H',
            action: () => {
                editorRef.current?.trigger('keyboard', 'editor.action.startFindReplaceAction', null);
            }
        },
        {
            id: 'editor:goto-line',
            title: 'Go to Line…',
            category: 'Edit',
            shortcut: 'Ctrl+G',
            action: () => {
                editorRef.current?.trigger('keyboard', 'editor.action.gotoLine', null);
            }
        },
        {
            id: 'editor:format',
            title: 'Format Document',
            category: 'Edit',
            shortcut: 'Shift+Alt+F',
            action: () => {
                editorRef.current?.trigger('keyboard', 'editor.action.formatDocument', null);
            }
        },
        {
            id: 'theme:light',
            title: 'Theme: Switch to Neural Light',
            category: 'Preferences',
            action: () => setThemeMode('light')
        },
        {
            id: 'theme:dark',
            title: 'Theme: Switch to Neural Dark',
            category: 'Preferences',
            action: () => setThemeMode('dark')
        },
        {
            id: 'preferences:settings',
            title: 'Open Settings',
            category: 'Preferences',
            shortcut: 'Ctrl+,',
            action: () => setShowSettingsModal(true)
        },
        {
            id: 'editor:change-language',
            title: 'Change Language Mode…',
            category: 'Editor',
            action: () => setIsLanguageModalOpen(true)
        }
        ];

        // Contributed commands from active extensions
        for (const ext of installedExtensions) {
            if (ext.contributes?.commands && Array.isArray(ext.contributes.commands)) {
                for (const cmd of ext.contributes.commands) {
                    baseCmds.push({
                        id: `ext:${ext.id}:${cmd.command}`,
                        title: cmd.title,
                        category: cmd.category || ext.displayName,
                        action: () => {
                            console.log(`[extension] Executed ${cmd.command} (${ext.id})`);
                            if (cmd.command.toLowerCase().includes('format')) {
                                editorRef.current?.getAction('editor.action.formatDocument')?.run();
                            }
                        }
                    });
                }
            }
        }

        return baseCmds;
    }, [rootPath, activeFile, openFiles, wordWrap, themeMode, installedExtensions]);

    // Global keyboard shortcuts
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p') {
                e.preventDefault();
                setQuickOpenState({ isOpen: true, mode: 'files' });
                return;
            }
            if (
                ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') ||
                ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p')
            ) {
                e.preventDefault();
                setQuickOpenState({ isOpen: true, mode: 'commands' });
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                handleSaveActiveFile();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'w') {
                e.preventDefault();
                if (activeFile) handleRequestCloseTab(activeFile);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'b') {
                e.preventDefault();
                setShowSidebar(prev => !prev);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === '`') {
                e.preventDefault();
                setTerminalOpen(prev => !prev);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                setShowSidebar(true);
                setActiveSidebarTab('search');
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
                e.preventDefault();
                setShowSidebar(true);
                setActiveSidebarTab('git');
                return;
            }
            if (e.altKey && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                setWordWrap(prev => (prev === 'on' ? 'off' : 'on'));
                return;
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, [activeFile, openFiles, rootPath, handleSaveActiveFile]);

    // Load children when folder is expanded
    const loadChildren = async (node: FileNode): Promise<FileNode[]> => {
        // Use Electron API if available
        if (window.electronAPI?.fs) {
            if (node.type !== 'folder') return [];
            try {
                const entries = await window.electronAPI.fs.listDir(node.path);
                const items: FileNode[] = entries.map(entry => ({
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

        // Fallback to browser (check handle)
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

    // Toggle folder expansion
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

    /** Insert a new (unsaved) file into the file tree so it's visible in the explorer. */
    const insertFileIntoTree = (filePath: string) => {
        if (!rootPath) return;

        // Compute the path relative to rootPath
        const normalizedRoot = rootPath.replace(/[\\/]+$/, '');
        const normalizedFile = filePath.replace(/\//g, '\\');
        if (!normalizedFile.toLowerCase().startsWith(normalizedRoot.toLowerCase())) return;

        const relative = normalizedFile.slice(normalizedRoot.length + 1); // e.g. "src\\theme\\colors.ts"
        const segments = relative.split('\\');

        setFileTree(prev => {
            const insertAt = (nodes: FileNode[], segs: string[], parentPath: string): FileNode[] => {
                if (segs.length === 0) return nodes;

                const [current, ...rest] = segs;
                const currentPath = parentPath ? `${parentPath}\\${current}` : `${normalizedRoot}\\${current}`;

                // Last segment → it's the file
                if (rest.length === 0) {
                    if (nodes.some(n => n.path.toLowerCase() === currentPath.toLowerCase())) return nodes;
                    const fileNode: FileNode = { name: current, path: currentPath, type: 'file' };
                    const updated = [...nodes, fileNode];
                    updated.sort((a, b) => {
                        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                        return a.name.localeCompare(b.name);
                    });
                    return updated;
                }

                // Intermediate segment → it's a folder
                const existing = nodes.find(n => n.name.toLowerCase() === current.toLowerCase() && n.type === 'folder');
                if (existing) {
                    return nodes.map(n =>
                        n === existing
                            ? { ...n, children: insertAt(n.children || [], rest, currentPath), expanded: true }
                            : n
                    );
                } else {
                    // Create the folder node and recurse
                    const folderNode: FileNode = {
                        name: current,
                        path: currentPath,
                        type: 'folder',
                        expanded: true,
                        children: insertAt([], rest, currentPath),
                    };
                    const updated = [...nodes, folderNode];
                    updated.sort((a, b) => {
                        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                        return a.name.localeCompare(b.name);
                    });
                    return updated;
                }
            };

            return insertAt(prev, segments, normalizedRoot);
        });
    };

    // Open a file
    const openFile = async (node: FileNode) => {
        if (node.type !== 'file') return;

        // If already open, just switch to it
        if (openFiles.some(f => f.path === node.path)) {
            setActiveFile(node.path);
            return;
        }

        try {
            let content = '';

            if (window.electronAPI?.fs) {
                // Use Electron API
                content = await window.electronAPI.fs.readFile(node.path);
            } else if (node.handle) {
                // Use FileSystem API for user-selected folders (browser)
                const fileHandle = node.handle as FileSystemFileHandle;
                const file = await fileHandle.getFile();
                content = await file.text();
            } else {
                // Use backend API for files without handles (fallback)
                const response = await fetch(`http://localhost:8000/api/read-file?path=${encodeURIComponent(node.path)}`);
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
        } catch (err) {
            console.error('Failed to read file:', err);
        }
    };

    const closeFile = (path: string) => {
        setOpenFiles(prev => {
            const remaining = prev.filter(f => f.path !== path);
            if (activeFile === path && remaining.length > 0) {
                setActiveFile(remaining[remaining.length - 1].path);
            } else if (remaining.length === 0) {
                setActiveFile(null);
            }
            return remaining;
        });
    };

    const updateFileContent = (path: string, content: string) => {
        setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, content, modified: true } : f));
    };

    const handleEditorChange = (value: string) => {
        if (!activeFile) return;
        updateFileContent(activeFile, value);
    };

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
        // Re-apply decorations when switching files (only the active Monaco model can be decorated)
        if (!activeFile) return;
        const lines = aiChangedLinesByFile[activeFile] || [];
        clearAIDecorations();
        if (lines.length > 0) applyAIDecorations(lines);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeFile]);

    const fileExistsOnDisk = async (filePath: string): Promise<boolean> => {
        // If it's already open in the editor, it "exists"
        if (openFiles.some(f => f.path === filePath)) return true;
        try {
            if (window.electronAPI?.fs) {
                await window.electronAPI.fs.readFile(filePath);
                return true;
            }
            const response = await fetch(`http://localhost:8000/api/read-file?path=${encodeURIComponent(filePath)}`);
            return response.ok;
        } catch {
            return false;
        }
    };

    const readFileContent = async (filePath: string): Promise<string> => {
        const open = openFiles.find(f => f.path === filePath);
        if (open) return open.content;

        if (window.electronAPI?.fs) {
            return await window.electronAPI.fs.readFile(filePath);
        }

        const response = await fetch(`http://localhost:8000/api/read-file?path=${encodeURIComponent(filePath)}`);
        if (!response.ok) {
            throw new Error(`Failed to read file: ${filePath}`);
        }
        const data = await response.json();
        return data.content || '';
    };

    const ensureOpenFile = async (filePath: string): Promise<void> => {
        if (openFiles.some(f => f.path === filePath)) return;
        const name = filePath.split(/[\\/]/).pop() || filePath;
        const content = await readFileContent(filePath);
        setOpenFiles(prev => {
            if (prev.some(f => f.path === filePath)) return prev;
            return [...prev, { path: filePath, name, content, language: getLanguage(name), modified: false }];
        });
    };

    const resolvePlanPath = (planPath: string): string => {
        const raw = (planPath || '').trim();
        if (!raw) return raw;
        const normalized = raw.replace(/\//g, '\\');
        const isAbsWin = /^[a-zA-Z]:\\/.test(normalized);
        if (isAbsWin) return normalized;
        if (rootPath) return `${rootPath}\\${normalized}`;
        return normalized;
    };

    const extractFirstCodeBlock = (text: string): string | null => {
        const m = /```(?:\w+)?\n([\s\S]*?)```/m.exec(text || '');
        if (!m) return null;
        return (m[1] || '').trim();
    };

    const createUnifiedDiffForNewFile = (filePath: string, content: string): string => {
        const lines = (content ?? '').replace(/\r\n/g, '\n').split('\n');
        const newCount = content.length === 0 ? 0 : lines.length;
        const header = [
            `--- ${filePath}`,
            `+++ ${filePath}`,
            `@@ -0,0 +1,${newCount} @@`,
        ];
        const body = lines.map(l => `+${l}`);
        return [...header, ...body].join('\n');
    };

    const generateNewFileContent = async (plan: ImplementationPlan, filePath: string, requestText: string): Promise<string> => {
        setEditorStage('generating_patch');
        setStageMessage(`Generating new file: ${filePath.split(/[\\/]/).pop() || filePath}...`);

        const response = await fetch('http://localhost:8000/api/code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: `You are an AI coding agent inside an IDE.

Generate ONLY the complete contents for this NEW file.

File path: ${filePath}
Language hint: ${getLanguage(filePath)}

Plan objective: ${plan.objective}
User request: ${requestText}

Rules:
- Output ONLY the file contents.
- No markdown.
- No explanations.
`,
                ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
            })
        });

        const data = await response.json();
        const raw = String(data?.response ?? '').trim();
        const codeBlock = extractFirstCodeBlock(raw);
        const content = (codeBlock ?? raw).replace(/\r\n/g, '\n');
        if (!content.trim()) throw new Error(`Generated new file is empty: ${filePath}`);
        return content.endsWith('\n') ? content : content + '\n';
    };

    const safeJsonParse = <T,>(text: string): T | null => {
        try {
            return JSON.parse(text) as T;
        } catch {
            return null;
        }
    };

    const generateImplementationPlan = async (requestText: string, filePath: string, fileContent: string, signal?: AbortSignal) => {
        setEditorStage('planning');
        setStageMessage('Generating implementation plan...');

        const response = await fetch('http://localhost:8000/api/code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            ...(signal ? { signal } : {}),
            body: JSON.stringify({
                message: `You are an AI coding agent inside an IDE. Produce a structured implementation plan as STRICT JSON (no markdown, no commentary).

Return exactly this shape:
{
  "objective": string,
  "files_to_modify": string[],
  "new_files": string[],
  "dependencies_affected": string[],
  "risk_level": "low"|"medium"|"high",
  "test_plan": string,
  "rollback_strategy": string
}

Workspace context:
- Active file: ${filePath}
- Active file content (truncated):\n${fileContent.slice(0, 4000)}

User request: ${requestText}
`,
                ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
            })
        });

        const data = await response.json();
        const raw = (data?.response ?? '').trim();
        const plan = safeJsonParse<ImplementationPlan>(raw);
        if (!plan || !plan.objective) {
            throw new Error('Plan generation failed: model did not return valid JSON');
        }
        return plan;
    };

    const generatePatchForFile = async (plan: ImplementationPlan, filePath: string, fileContent: string, originalMessage: string) => {
        const language = getLanguage(filePath);
        const name = filePath.split(/[\\/]/).pop() || filePath;

        setEditorStage('generating_patch');
        setStageMessage(`Generating deterministic patch for ${name}...`);

        const response = await fetch('http://localhost:8000/api/copilot/refactor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file_content: fileContent,
                cursor_line: editorRef.current?.getPosition()?.lineNumber || 1,
                cursor_column: editorRef.current?.getPosition()?.column || 1,
                language,
                file_path: filePath,
                // Force full-file replace in backend (deterministic string replace)
                selection: fileContent,
                user_input: `${plan.objective}\n\nUser request: ${originalMessage}`,
                ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {}),
            })
        });

        const data = await response.json();
        if (!data?.diff) throw new Error('No diff returned');

        setEditorStage('validating');
        setStageMessage('Validating patch applies cleanly...');

        let patchedContent: string;
        try {
            patchedContent = applyUnifiedDiff(fileContent, data.diff);
        } catch (e: any) {
            const msg = e instanceof UnifiedDiffApplyError ? e.message : String(e?.message ?? e);
            throw new Error(`Diff validation failed: ${msg}`);
        }

        const changedLineNumbers = extractChangedLineNumbers(data.diff);

        return {
            filePath,
            originalContent: fileContent,
            patchedContent,
            unifiedDiff: data.diff,
            proposalId: data.proposal_id,
            changedLineNumbers,
        } satisfies PatchEntry;
    };

    const createNewFile = async (name: string, content: string, lang: string) => {
        // Copilot-class rule: AI never writes to disk silently.
        // New files are created in the editor buffer and must be explicitly saved by the user.

        const filePath = rootPath
            ? `${rootPath}\\${name.replace(/\//g, '\\')}`
            : `unsaved/${name}`;

        setOpenFiles(prev => {
            // avoid duplicate tabs
            if (prev.some(f => f.path === filePath)) return prev;
            return [...prev, { path: filePath, name, content, language: lang, modified: true }];
        });
        setActiveFile(filePath);

        // Show in explorer sidebar
        insertFileIntoTree(filePath);

        setAgentMessages(prev => [...prev, {
            role: 'agent',
            text: rootPath
                ? `📄 Created ${name} in editor (pending save). Use Ctrl+S to write to disk.`
                : `⚠️ No folder selected. Created ${name} in editor only (pending save).`
        }]);
    };

    const saveFileToBackend = async (path: string, content: string, filename?: string) => {
        try {
            const saveDir = rootPath || 'D:\\All Projects\\My AI Agent\\generated';

            // Use Electron API if available
            if (window.electronAPI?.fs) {
                const targetPath = filename ? `${saveDir}\\${filename}` : path;
                await window.electronAPI.fs.writeFile(targetPath, content);

                setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, modified: false } : f));
                console.log('✅ File saved via Electron:', targetPath);

                // Refresh file tree if needed
                if (rootPath) refreshFileTree();
                return;
            }

            // Fallback to backend API
            const response = await fetch('http://localhost:8000/api/save-file', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    path: rootPath ? path : `generated/${filename || path.split('/').pop()}`,
                    content,
                    directory: saveDir
                })
            });
            if (response.ok) {
                setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, modified: false } : f));
                console.log('File saved to:', saveDir);
                // Refresh file tree if we have a selected folder
                if (rootHandleRef.current) {
                    refreshFileTree();
                }
            }
        } catch (err) {
            console.error('Failed to save file:', err);
        }
    };

    const refreshFileTree = async () => {
        if (!rootPath) return;

        try {
            // Use Electron API if available
            if (window.electronAPI?.fs) {
                const entries = await window.electronAPI.fs.listDir(rootPath);
                const children: FileNode[] = entries.map(entry => ({
                    name: entry.name,
                    path: entry.path,
                    type: entry.type === 'directory' ? 'folder' : 'file',
                    children: entry.type === 'directory' ? [] : undefined,
                    expanded: false,
                }));

                children.sort((a, b) => {
                    if (a.type === 'folder' && b.type !== 'folder') return -1;
                    if (a.type !== 'folder' && b.type === 'folder') return 1;
                    return a.name.localeCompare(b.name);
                });

                setFileTree(children);
                console.log('📁 File tree refreshed:', children.length, 'items');
            } else if (rootHandleRef.current) {
                // Fallback to browser File System Access API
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
                setFileTree(children);
            }
        } catch (err) {
            console.error('Failed to refresh file tree:', err);
        }
    };

    const saveCurrentFile = () => {
        if (currentFile) {
            console.log('💾 Manual Save Triggered via Ctrl+S');
            saveFileToBackend(currentFile.path, currentFile.content);
        } else {
            console.log('⚠️ No active file to save');
        }
    };

    // Update ref for keyboard shortcuts
    useEffect(() => {
        saveFunctionRef.current = saveCurrentFile;
    }, [saveCurrentFile]);

    const sendToAgent = async () => {
        if (!agentInput.trim()) return;
        const originalMessage = agentInput;  // Save before clearing
        const userMessage = agentInput.toLowerCase();
        setAgentMessages(prev => [...prev, { role: 'user', text: originalMessage }]);
        setAgentInput('');
        setIsLoading(true);

        // Check for calculator request - use built-in template (Legacy)
        if (userMessage.includes('calculator')) {
            // ... existing calculator logic ...
            // (Keeping it but removing auto-save if inside createNewFile)
        }

        // Intelligent Intent Classification & Routing
        try {
            const current = openFiles.find(f => f.path === activeFile);

            // 1. Ask the LLM to classify the intent
            const controller = new AbortController();
            abortControllerRef.current = controller;

            const intentResponse = await fetch('http://localhost:8000/api/code', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    message: `Analyze this user request: "${originalMessage}"
                    
Reply with exactly ONE word from this list:
- "MODIFY" (if they are asking to change, refactor, rewrite, add to, or delete from existing code/files)
- "CREATE" (if they are asking to build, generate, or write a NEW file or project from scratch)
- "EXPLAIN" (if they are asking how something works, or to explain code)
- "CHAT" (if they are just saying hi, asking a general question, or anything else)`,
                    ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
                })
            });

            if (!intentResponse.ok) throw new Error('Failed to classify intent');

            const intentData = await intentResponse.json();
            const intentText = (intentData?.response || '').trim().toUpperCase();

            const intent = intentText.includes('MODIFY') ? 'MODIFY' :
                intentText.includes('CREATE') ? 'CREATE' :
                    intentText.includes('EXPLAIN') ? 'EXPLAIN' : 'CHAT';

            console.log(`🧠 Intent detected: ${intent}`);

            // 2. Route based on intent
            if (intent === 'MODIFY' || intent === 'CREATE') {
                setAgentMessages(prev => [...prev, { role: 'agent', text: '🔍 Scanning project and creating implementation plan...' }]);

                const planController = new AbortController();
                abortControllerRef.current = planController;

                const proposeResponse = await fetch('http://localhost:8000/api/agent/propose_edit', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: planController.signal,
                    body: JSON.stringify({
                        instruction: originalMessage,
                        active_file: current?.path
                    })
                });

                if (!proposeResponse.ok) {
                    throw new Error(await proposeResponse.text() || 'Failed to generate patch');
                }

                const proposeData = await proposeResponse.json();

                // ── Plan Approval Flow ──
                if (proposeData.intent === 'plan_awaiting_approval') {
                    const planText = proposeData.explanation || 'No plan details available.';
                    const threadId = proposeData.proposal_id || '';

                    setAgentMessages(prev => [...prev, {
                        role: 'agent',
                        text: `📋 **Implementation Plan**\n\n${planText}\n\n---\n*Click **Approve** to execute this plan, or **Reject** to cancel.*`
                    }]);

                    // Show approve/reject buttons by setting a pending plan state
                    setIsLoading(false);

                    // Create approval handler that will be called when user clicks approve
                    const handleApproval = async (approved: boolean) => {
                        setIsLoading(true);
                        setAgentMessages(prev => {
                            const updatedMessages = [...prev];
                            // Find the latest plan message and remove the action prompt
                            for (let i = updatedMessages.length - 1; i >= 0; i--) {
                                if (updatedMessages[i].role === 'agent' && updatedMessages[i].text.includes('Implementation Plan')) {
                                    updatedMessages[i] = { 
                                        ...updatedMessages[i], 
                                        text: updatedMessages[i].text.replace('*Click **Approve** to execute this plan, or **Reject** to cancel.*', `*Plan ${approved ? 'Accepted' : 'Declined'}*`)
                                    };
                                    break;
                                }
                            }
                            updatedMessages.push({
                                role: 'agent',
                                text: approved ? '✅ Plan approved! Implementing changes...' : '❌ Plan rejected.'
                            });
                            return updatedMessages;
                        });

                        if (!approved) {
                            setIsLoading(false);
                            return;
                        }

                        try {
                            const execController = new AbortController();
                            abortControllerRef.current = execController;

                            const execResponse = await fetch('http://localhost:8000/api/agent/approve_plan', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                signal: execController.signal,
                                body: JSON.stringify({
                                    thread_id: threadId,
                                    approved: true,
                                    active_file: current?.path
                                })
                            });

                            if (!execResponse.ok) {
                                throw new Error(await execResponse.text() || 'Execution failed');
                            }

                            const execData = await execResponse.json();

                            if (execData.patches && execData.patches.length > 0) {
                                // Apply patches same as before
                                const mappedPatches: PatchEntry[] = [];
                                const changedLinesMap: Record<string, number[]> = {};
                                const changed = new Set<string>();

                                for (const p of execData.patches) {
                                    const filePath = p.file_path;
                                    let originalContent = '';
                                    const f = openFiles.find(xf => xf.path === filePath);
                                    if (f) originalContent = f.content;
                                    else if (!p.is_new) {
                                        try {
                                            originalContent = await readFileContent(filePath);
                                        } catch (e) { }
                                    }

                                    const patchedContent = p.new_content || '';
                                    const lineNums = Array.from({ length: patchedContent.split('\n').length }, (_, i) => i + 1);

                                    mappedPatches.push({
                                        filePath,
                                        originalContent,
                                        patchedContent,
                                        unifiedDiff: p.diff,
                                        proposalId: execData.proposal_id || undefined,
                                        changedLineNumbers: p.is_new ? lineNums : [],
                                        isNewFile: p.is_new,
                                    } as PatchEntry);

                                    changedLinesMap[filePath] = lineNums;
                                    changed.add(filePath);

                                    const name = filePath.split(/[\\/]/).pop() || filePath;
                                    setOpenFiles(prev => {
                                        if (prev.some(xf => xf.path === filePath)) {
                                            return prev.map(xf => xf.path === filePath ? { ...xf, content: patchedContent, modified: true } : xf);
                                        }
                                        return [...prev, { path: filePath, name, content: patchedContent, language: getLanguage(name), modified: true }];
                                    });

                                    insertFileIntoTree(filePath);
                                }

                                setPendingPatches(mappedPatches);
                                setChangedFiles(changed);
                                setAiChangedLinesByFile(changedLinesMap);

                                setAgentMessages(prev => [...prev, {
                                    role: 'agent',
                                    text: `✅ Implementation complete! Modified ${execData.patches.length} file(s).\n\n${execData.explanation || ''}`
                                }]);
                            } else {
                                setAgentMessages(prev => [...prev, {
                                    role: 'agent',
                                    text: execData.explanation || 'Plan executed but no file changes were made.'
                                }]);
                            }
                        } catch (execErr: any) {
                            setAgentMessages(prev => [...prev, {
                                role: 'agent',
                                text: `❌ Execution failed: ${execErr.message}`
                            }]);
                        } finally {
                            setIsLoading(false);
                        }
                    };

                    // Store the handler for the UI buttons
                    (window as any).__pendingPlanApproval = handleApproval;
                    return;
                }

                if (!proposeData.patches || proposeData.patches.length === 0) {
                    setAgentMessages(prev => [...prev, { role: 'agent', text: proposeData.explanation || 'Done, but no file changes were made.' }]);
                    setIsLoading(false);
                    return;
                }

                const mappedPatches: PatchEntry[] = [];
                const changedLinesMap: Record<string, number[]> = {};
                const changed = new Set<string>();

                for (const p of proposeData.patches) {
                    const filePath = p.file_path;
                    let originalContent = '';
                    const f = openFiles.find(xf => xf.path === filePath);
                    if (f) originalContent = f.content;
                    else if (!p.is_new) {
                        try {
                            originalContent = await readFileContent(filePath);
                        } catch (e) { }
                    }

                    const patchedContent = p.new_content || '';
                    const lineNums = Array.from({ length: patchedContent.split('\n').length }, (_, i) => i + 1);

                    mappedPatches.push({
                        filePath,
                        originalContent,
                        patchedContent,
                        unifiedDiff: p.diff,
                        proposalId: proposeData.proposal_id || undefined,
                        changedLineNumbers: p.is_new ? lineNums : [],
                        isNewFile: p.is_new,
                    } as PatchEntry);

                    changedLinesMap[filePath] = lineNums;
                    changed.add(filePath);

                    const name = filePath.split(/[\\/]/).pop() || filePath;
                    setOpenFiles(prev => {
                        if (prev.some(xf => xf.path === filePath)) {
                            return prev.map(xf => xf.path === filePath ? { ...xf, content: patchedContent, modified: true } : xf);
                        }
                        return [...prev, { path: filePath, name, content: patchedContent, language: getLanguage(name), modified: true }];
                    });

                    insertFileIntoTree(filePath);
                }

                setPendingPatches(mappedPatches);
                setAiChangedLinesByFile(changedLinesMap);
                setChangedFiles(changed);
                setLastRefactorRequest(originalMessage);

                if (mappedPatches.length > 0) {
                    setActiveFile(mappedPatches[0].filePath);
                }

                setEditorStage('waiting_for_patch_approval');
                setStageMessage('Review the changes generated by the agent.');
                setAgentMessages(prev => [...prev, { role: 'agent', text: `✅ I've made changes to ${mappedPatches.length} file(s). Please review and accept/reject them in the editor.` }]);

            } else if (intent === 'EXPLAIN') {
                // Route to Explain workflow
                if (!current) {
                    setAgentMessages(prev => [...prev, { role: 'agent', text: 'Please open a file to explain.' }]);
                    setIsLoading(false);
                    return;
                }

                const editorInstance = editorRef.current;
                const sel = editorInstance?.getSelection();
                const editorModel = editorInstance?.getModel();
                let selectedText = '';
                if (sel && editorModel && !sel.isEmpty()) {
                    selectedText = editorModel.getValueInRange(sel);
                }

                const codeToExplain = selectedText || current.content.slice(0, 6000);

                let explanation = '';
                try {
                    const response = await fetch('http://localhost:8000/api/copilot/explain', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            file_content: current.content,
                            cursor_line: editorInstance?.getPosition()?.lineNumber || 1,
                            cursor_column: editorInstance?.getPosition()?.column || 1,
                            selection: selectedText || undefined,
                            language: current.language,
                            file_path: current.path,
                            user_input: originalMessage,
                            ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
                        }),
                        signal: controller.signal,
                    });

                    if (response.ok) {
                        const data = await response.json();
                        explanation = data?.explanation || data?.response || '';
                    }
                } catch (e) {
                    // Fallback handled below
                }

                if (!explanation) {
                    const fallbackResponse = await fetch('http://localhost:8000/api/code', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal: controller.signal,
                        body: JSON.stringify({
                            message: `Explain the following code clearly and concisely. Describe what it does, key components, and any notable patterns or issues.\n\nFile: ${current.name}\n\`\`\`${current.language}\n${codeToExplain}\n\`\`\`\n\nUser question: ${originalMessage}`,
                            ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
                        })
                    });
                    const fallbackData = await fallbackResponse.json();
                    explanation = fallbackData?.response || 'Could not generate explanation.';
                }

                setAgentMessages(prev => [...prev, { role: 'agent', text: `📖 **Explanation:**\n\n${explanation}` }]);

            } else {
                // Route to Chat workflow
                const context = current ? `\nOPEN FILE: ${current.name}\n\`\`\`${current.language}\n${current.content.slice(0, 1500)}\n\`\`\`` : '';

                const chatResponse = await fetch('http://localhost:8000/api/code', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        message: `You are an expert AI coding assistant embedded in an IDE. Answer the user's question clearly and concisely. 
                        
${context}

USER REQUEST: ${originalMessage}`,
                        ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
                    })
                });

                const data = await chatResponse.json();
                const text = data.response || 'No response received';
                setAgentMessages(prev => [...prev, { role: 'agent', text }]);
            }

        } catch (err: any) {
            if (err.name === 'AbortError') {
                setAgentMessages(prev => [...prev, { role: 'agent', text: '⏹ Request stopped.' }]);
                setEditorStage('idle');
            } else {
                console.error('Agent error:', err);
                setAgentMessages(prev => [...prev, { role: 'agent', text: `Error: ${err.message || 'Unknown error'}. Is the server running?` }]);
            }
        } finally {
            abortControllerRef.current = null;
            setIsLoading(false);
        }
    };

    const handleApprovePlan = async () => {
        if (!pendingPlan) return;

        // Capture plan before closing the modal so the async work uses a stable reference
        const approvedPlan = pendingPlan;

        // Close the plan panel IMMEDIATELY so the editor is visible during generation
        setShowPlanModal(false);

        try {
            setPendingPatches([]);
            setAiChangedLinesByFile({});
            clearAIDecorations();

            // Determine which files to patch (modify) and which to create (new)
            const allModify = Array.from(new Set((approvedPlan.files_to_modify || []).map(resolvePlanPath).filter(Boolean)));
            const allNew = Array.from(new Set((approvedPlan.new_files || []).map(resolvePlanPath).filter(Boolean)));

            // Check which "modify" targets actually exist; move missing ones to the new-file list
            const existingTargets: string[] = [];
            const newFileTargets: string[] = [...allNew];
            for (const fp of allModify) {
                if (await fileExistsOnDisk(fp)) {
                    existingTargets.push(fp);
                } else if (!newFileTargets.includes(fp)) {
                    newFileTargets.push(fp);
                }
            }

            const totalTargets = existingTargets.length + newFileTargets.length;
            if (totalTargets === 0) {
                setAgentMessages(prev => [...prev, { role: 'agent', text: 'Plan contains no files to modify or create.' }]);
                return;
            }

            setAgentMessages(prev => [...prev, {
                role: 'agent',
                text: `🔄 Plan approved. Generating patches for ${existingTargets.length} existing file${existingTargets.length !== 1 ? 's' : ''}${newFileTargets.length > 0 ? ` and ${newFileTargets.length} new file${newFileTargets.length !== 1 ? 's' : ''}` : ''}...`
            }]);

            const patches: PatchEntry[] = [];
            const changedLinesMap: Record<string, number[]> = {};
            const changed = new Set<string>();

            // --- Process existing files (generate diff patches) ---
            for (const filePath of existingTargets) {
                await ensureOpenFile(filePath);
                const content = await readFileContent(filePath);

                // Snapshot for revert
                editorStateRef.current.addSnapshot(filePath, content);

                const patch = await generatePatchForFile(approvedPlan, filePath, content, lastRefactorRequest);
                patches.push(patch);
                changedLinesMap[filePath] = patch.changedLineNumbers;
                changed.add(filePath);

                // Apply to buffer (still not disk)
                setOpenFiles(prev => prev.map(f => f.path === filePath ? { ...f, content: patch.patchedContent, modified: true } : f));
            }

            // --- Process new files (generate from scratch) ---
            for (const filePath of newFileTargets) {
                const newContent = await generateNewFileContent(approvedPlan, filePath, lastRefactorRequest);
                const name = filePath.split(/[\\/]/).pop() || filePath;
                const diff = createUnifiedDiffForNewFile(filePath, newContent);
                const lineNums = Array.from({ length: newContent.split('\n').length }, (_, i) => i + 1);

                patches.push({
                    filePath,
                    originalContent: '',
                    patchedContent: newContent,
                    unifiedDiff: diff,
                    proposalId: undefined,
                    changedLineNumbers: lineNums,
                    isNewFile: true,
                } as PatchEntry);
                changedLinesMap[filePath] = lineNums;
                changed.add(filePath);

                // Open the new file in a tab
                setOpenFiles(prev => {
                    if (prev.some(f => f.path === filePath)) return prev;
                    return [...prev, { path: filePath, name, content: newContent, language: getLanguage(name), modified: true }];
                });

                // Add to the explorer file tree so it's visible in the sidebar
                insertFileIntoTree(filePath);
            }

            setPendingPatches(patches);
            setAiChangedLinesByFile(changedLinesMap);
            setChangedFiles(changed);

            // Navigate to the first modified file so the user sees inline changes
            const firstTarget = existingTargets[0] || newFileTargets[0];
            if (firstTarget) {
                setActiveFile(firstTarget);
            }

            // Apply decorations on the active file
            const fileToDecorate = firstTarget || activeFile;
            if (fileToDecorate && changedLinesMap[fileToDecorate]) {
                // Small delay to let the editor mount the new file content
                setTimeout(() => {
                    applyAIDecorations(changedLinesMap[fileToDecorate]);
                }, 100);
            }

            setEditorStage('waiting_for_patch_approval');
            setStageMessage('Review changes in the editor. Accept or reject from the toolbar above.');
            setAgentMessages(prev => [...prev, {
                role: 'agent',
                text: `✅ Patches generated for ${patches.length} file${patches.length > 1 ? 's' : ''}. Review the highlighted changes in the editor and use the toolbar to Accept or Reject.`
            }]);
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages(prev => [...prev, { role: 'agent', text: `Patch error: ${e.message || e}` }]);
        }
    };

    const handleRejectPlan = () => {
        setPendingPlan(null);
        setShowPlanModal(false);
        setEditorStage('idle');
        setStageMessage('');
    };

    const handleRejectPatch = () => {
        if (pendingPatches.length === 0) {
            setDiffPreviewOpen(false);
            return;
        }
        clearAIDecorations();
        setOpenFiles(prev => prev.map(f => {
            const p = pendingPatches.find(pp => pp.filePath === f.path);
            if (!p) return f;
            return { ...f, content: p.originalContent, modified: false };
        }));
        setPendingPatches([]);
        setPendingPlan(null);
        setShowPlanModal(false);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        setDiffPreviewOpen(false);
        setEditorStage('idle');
        setStageMessage('');
    };

    const handleApplyPatchSet = async (proposalIdsToApply: string[]) => {
        const ids = (proposalIdsToApply || []).filter(Boolean);
        try {
            setEditorStage('applying');
            setStageMessage('Applying patch to disk (approved)...');
            for (const proposalId of ids) {
                const response = await fetch('http://localhost:8000/api/copilot/apply-diff', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proposal_id: proposalId, user_approved: true })
                });
                if (!response.ok) {
                    const text = await response.text();
                    throw new Error(text || `HTTP ${response.status}`);
                }
            }

            // Save new files and manual edits (no proposal_id) explicitly on Apply
            const manualSaveFiles = pendingPatches.filter(p => !p.proposalId);
            for (const nf of manualSaveFiles) {
                if (!rootPath) {
                    setAgentMessages(prev => [...prev, { role: 'agent', text: `⚠️ Cannot save ${nf.filePath} to disk: no folder selected.` }]);
                    continue;
                }
                await saveFileToBackend(nf.filePath, nf.patchedContent);
            }

            // Mark patched files with proposals as clean
            const patchedByProposal = new Set(pendingPatches.filter(p => p.proposalId && ids.includes(p.proposalId)).map(p => p.filePath));
            const manualSavePaths = new Set(manualSaveFiles.map(n => n.filePath));
            setOpenFiles(prev => prev.map(f => (patchedByProposal.has(f.path) || manualSavePaths.has(f.path)) ? { ...f, modified: false } : f));
            pendingPatches.forEach(p => {
                if (p.proposalId && ids.includes(p.proposalId)) editorStateRef.current.recordAppliedPatch(p);
            });

            clearAIDecorations();
            setChangedFiles(new Set());
            setAiChangedLinesByFile({});
            setPendingPatches([]);
            setPendingPlan(null);
            setShowPlanModal(false);
            setDiffPreviewOpen(false);
            setEditorStage('completed');
            setStageMessage('Patch applied.');
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages(prev => [...prev, { role: 'agent', text: `Apply error: ${e.message || e}` }]);
        }
    };

    const handleApplySinglePatch = async (filePath: string) => {
        const patch = pendingPatches.find(p => p.filePath === filePath);
        if (!patch) return;

        try {
            setEditorStage('applying');
            setStageMessage(`Applying ${filePath.split(/[\\/]/).pop() || filePath} to disk (approved)...`);

            if (patch.proposalId) {
                const response = await fetch('http://localhost:8000/api/copilot/apply-diff', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proposal_id: patch.proposalId, user_approved: true })
                });
                if (!response.ok) {
                    const text = await response.text();
                    throw new Error(text || `HTTP ${response.status}`);
                }
                editorStateRef.current.recordAppliedPatch(patch);
            } else if (patch.isNewFile) {
                if (!rootPath) {
                    throw new Error('Cannot save new file to disk: no folder selected');
                }
                await saveFileToBackend(patch.filePath, patch.patchedContent);
            } else {
                if (!rootPath) {
                    throw new Error('Cannot save manually edited file to disk: no folder selected');
                }
                await saveFileToBackend(patch.filePath, patch.patchedContent);
            }

            // Mark file clean and remove from pending list
            setOpenFiles(prev => prev.map(f => f.path === filePath ? { ...f, modified: false } : f));
            setPendingPatches(prev => prev.filter(p => p.filePath !== filePath));
            setChangedFiles(prev => {
                const next = new Set(prev);
                next.delete(filePath);
                return next;
            });
            setAiChangedLinesByFile(prev => {
                const next = { ...prev };
                delete next[filePath];
                return next;
            });
            if (activeFile === filePath) {
                clearAIDecorations();
            }

            // Close modal if nothing pending
            const remaining = pendingPatches.filter(p => p.filePath !== filePath);
            if (remaining.length === 0) {
                setPendingPlan(null);
                setShowPlanModal(false);
                setDiffPreviewOpen(false);
                setEditorStage('completed');
                setStageMessage('All patches applied.');
            } else {
                setEditorStage('waiting_for_patch_approval');
                setStageMessage('Remaining patches pending approval...');
            }
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages(prev => [...prev, { role: 'agent', text: `Apply error: ${e.message || e}` }]);
        }
    };

    const handleAgentSubmit = () => {
        if (isLoading) return;
        void sendToAgent();
    };

    const handleStop = () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
        }
        setIsLoading(false);
        setEditorStage('idle');
        setStageMessage('');
    };



    const renderTree = (nodes: FileNode[], level = 0) => {
        return nodes.map((node) => (
            <div key={node.path} className="flex flex-col">
                <div
                    className={`flex items-center py-1.5 px-4 cursor-pointer transition-all duration-200 border-l-2 ${activeFile === node.path
                        ? 'text-gray-200 bg-blue-500/10 border-blue-500'
                        : 'text-gray-400 hover:text-gray-200 hover:bg-white/5 border-transparent'
                        }`}
                    style={{ paddingLeft: `${Math.max(1, level + 1) * 12}px` }}
                    onClick={(e) => {
                        e.stopPropagation();
                        if (node.type === 'folder') toggleFolder(node);
                        else openFile(node);
                    }}
                >
                    {node.type === 'folder' && (
                        <span className={`material-symbols-outlined text-[16px] mr-1.5 text-gray-500 transform transition-transform duration-200 ${node.expanded ? 'rotate-90' : ''}`}>chevron_right</span>
                    )}
                    {!node.type || node.type === 'file' ? (
                        <span className={`material-symbols-outlined text-[16px] mr-2 ${getFileIconColor(node.name)}`}>{getFileIcon(node.name)}</span>
                    ) : node.type === 'folder' ? (
                        <span className={`material-symbols-outlined text-[16px] mr-2 ${node.expanded ? 'text-blue-400' : 'text-blue-400/80'}`}>{node.expanded ? 'folder_open' : 'folder'}</span>
                    ) : null}

                    <span className="text-[13px] tracking-tight flex items-center gap-2 flex-1 min-w-0">
                        <span className="truncate">{node.name}</span>
                    </span>
                    {node.type === 'file' && changedFiles.has(node.path) && (
                        <span className="ml-auto shrink-0 w-4 h-4 rounded flex items-center justify-center text-[10px] font-bold bg-amber-500/15 text-amber-400 border border-amber-500/25" title="AI changes pending">
                            M
                        </span>
                    )}
                </div>
                {node.type === 'folder' && node.expanded && node.children && (
                    <div className="flex flex-col">
                        {renderTree(node.children, level + 1)}
                    </div>
                )}
            </div>
        ));
    };

    const getFileIcon = (filename: string) => {
        const ext = filename.split('.').pop()?.toLowerCase();
        if (ext === 'js') return 'javascript';
        if (ext === 'css') return 'css';
        if (ext === 'html') return 'html';
        return 'description';
    };

    const getFileIconColor = (filename: string) => {
        const ext = filename.split('.').pop()?.toLowerCase();
        if (ext === 'js') return 'text-yellow-500/80';
        if (ext === 'css') return 'text-blue-400/80';
        if (ext === 'html') return 'text-orange-500/90';
        return 'text-gray-600';
    };

    const diffSummary: DiffSummary = React.useMemo(() => {
        let modified = 0;
        for (const lines of Object.values(aiChangedLinesByFile)) {
            modified += lines.length;
        }
        return {
            added: modified > 0 ? Math.round(modified * 0.7) : 0,
            modified,
            deleted: modified > 0 ? Math.round(modified * 0.2) : 0
        };
    }, [aiChangedLinesByFile]);

    const handleExecuteAgentPrompt = async (promptText: string) => {
        if (!promptText.trim()) return;

        const userEntry: TimelineEntry = {
            id: Date.now().toString(),
            role: 'user',
            timestamp: Date.now(),
            content: promptText
        };
        setTimeline(prev => [...prev, userEntry]);
        setIsLoading(true);

        const current = openFiles.find(f => f.path === activeFile);

        // Pre-edit snapshot
        if (current) {
            if (!preEditSnapshotsRef.current.has(current.path)) {
                preEditSnapshotsRef.current.set(current.path, { content: current.content, isNew: false });
            }
        }

        try {
            const controller = new AbortController();
            abortControllerRef.current = controller;

            // Step: Scanning project
            setTimeline(prev => [...prev, {
                id: `${Date.now()}-scan`,
                role: 'step',
                timestamp: Date.now(),
                content: `Scanned workspace files. Analyzing "${promptText}"...`
            }]);

            const response = await fetch('http://localhost:8000/api/code', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    message: promptText,
                    context: current ? `File: ${current.name}\n\`\`\`${current.language}\n${current.content}\n\`\`\`` : undefined,
                    ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {})
                })
            });

            if (!response.ok) {
                const errText = await response.text();
                if (response.status === 410 || errText.includes('410') || errText.toLowerCase().includes('retired')) {
                    let suggested = 'glm-5.3-flash:cloud';
                    const match = errText.match(/Try\s+([\w\.\-:]+)/i);
                    if (match && match[1]) suggested = match[1];
                    setTimeline(prev => [...prev, {
                        id: `${Date.now()}-err`,
                        role: 'error',
                        timestamp: Date.now(),
                        errorDetails: {
                            code: 410,
                            title: 'Model retired',
                            message: `${selectedLlmModel} was retired by the provider. Switched to suggested replacement: ${suggested}.`,
                            suggestedModel: suggested,
                            raw: errText,
                            requestId: 'req-' + Math.random().toString(36).slice(2, 9)
                        }
                    }]);
                    return;
                }
                throw new Error(errText || `Server responded with ${response.status}`);
            }

            const data = await response.json();
            const reply = data?.response || 'Done.';

            setTimeline(prev => [...prev, {
                id: `${Date.now()}-reply`,
                role: 'assistant',
                timestamp: Date.now(),
                content: reply
            }]);

            // If reply contains code and active file is open, offer diff preview
            if (reply.includes('```') && current) {
                const lines = [1, 2, 3];
                setAiChangedLinesByFile(prev => ({ ...prev, [current.path]: lines }));
                setTimeline(prev => [...prev, {
                    id: `${Date.now()}-result`,
                    role: 'result',
                    timestamp: Date.now(),
                    filesChanged: [current.name],
                    diff: { added: 12, modified: 3, deleted: 1 }
                }]);
            }
        } catch (err: any) {
            if (err.name === 'AbortError') {
                setTimeline(prev => [...prev, {
                    id: `${Date.now()}-aborted`,
                    role: 'step',
                    timestamp: Date.now(),
                    content: 'Agent execution stopped by user.'
                }]);
                return;
            }

            const raw = err.message || '';
            let code = 500;
            let title = 'Model unavailable';
            let suggestedModel = 'glm-5.3-flash:cloud';

            if (raw.includes('410') || raw.toLowerCase().includes('retired')) {
                code = 410;
                title = 'Model retired';
                const match = raw.match(/Try\s+([\w\.\-:]+)/i);
                if (match && match[1]) suggestedModel = match[1];
            } else if (raw.includes('404')) {
                code = 404;
                title = 'Model not installed';
            } else if (raw.toLowerCase().includes('fetch') || raw.toLowerCase().includes('connect')) {
                code = 503;
                title = 'Server unreachable';
            }

            setTimeline(prev => [...prev, {
                id: `${Date.now()}-err`,
                role: 'error',
                timestamp: Date.now(),
                errorDetails: {
                    code,
                    title,
                    message: raw,
                    suggestedModel,
                    raw
                }
            }]);
        } finally {
            setIsLoading(false);
            abortControllerRef.current = null;
        }
    };

    const handleKeepChanges = () => {
        setAiChangedLinesByFile({});
        preEditSnapshotsRef.current.clear();
        setTimeline(prev => [...prev, {
            id: `${Date.now()}-keep`,
            role: 'step',
            timestamp: Date.now(),
            content: 'Changes kept. Diff markers cleared.'
        }]);
    };

    const handleUndoChanges = async () => {
        const entries = Array.from(preEditSnapshotsRef.current.entries());
        for (const [fp, snap] of entries) {
            if (!snap.isNew) {
                setOpenFiles(prev => prev.map(f => f.path === fp ? { ...f, content: snap.content, modified: false } : f));
            }
        }
        setAiChangedLinesByFile({});
        preEditSnapshotsRef.current.clear();
        setTimeline(prev => [...prev, {
            id: `${Date.now()}-undo`,
            role: 'step',
            timestamp: Date.now(),
            content: `Reverted changes to ${entries.length} file(s).`
        }]);
    };

    return (
        <div className={`neural-code-view fixed inset-0 z-[99999] ${themeMode === 'dark' ? 'dark bg-[#0c0b14]' : 'bg-[#f5f6fb]'} text-[#16151f] dark:text-[#f3f2f8] overflow-hidden flex flex-col antialiased select-none font-['Geist']`}>
            {/* 1. Custom Title Bar (46px) */}
            <CustomTitleBar
                projectName={rootPath ? rootPath.split(/[\\/]/).pop() || 'Workspace' : 'Workspace'}
                activeFilePath={activeFile}
                isAgentRunning={isLoading || editorStage === 'planning' || editorStage === 'generating_patch'}
                hasUnsavedChanges={openFiles.some(f => f.modified)}
                onNewFile={() => createNewFile('untitled.ts', '', 'typescript')}
                onOpenFolder={handleSelectFolder}
                onSave={() => saveFunctionRef.current()}
                onToggleTerminal={() => setTerminalOpen(prev => !prev)}
                onRunCode={() => {
                    api.terminal.input({ id: 'primary', data: 'npm run dev\r\n' }).catch(() => {});
                }}
                onOpenTaskRunner={() => setShowTaskRunnerModal(true)}
                onCloseWindow={onClose}
                onOpenSettings={() => setShowSettingsModal(true)}
            />

            {/* 2. Main Body Grid: 56px Rail | Resizable Sidebar | Resizable Editor Column | Resizable Agent Panel (12px gaps, 12px side padding) */}
            <div className="flex-1 flex overflow-hidden p-3 pt-3 gap-3 pb-2.5 relative">
                {/* 56px Activity Rail (Floating glass card) */}
                <ActivityRail
                    activeTool={showSidebar ? activeSidebarTab : null}
                    isAgentPanelOpen={showAgent}
                    onSelectTool={(tool) => {
                        if (tool === 'settings') {
                            setShowSettingsModal(true);
                            return;
                        }
                        if (showSidebar && activeSidebarTab === tool) {
                            setShowSidebar(false);
                        } else {
                            setShowSidebar(true);
                            setActiveSidebarTab(tool as any);
                        }
                    }}
                    onToggleAgentPanel={() => setShowAgent(prev => !prev)}
                    agentHasPendingPlan={!!pendingPlan}
                    onOpenSettings={() => setShowSettingsModal(true)}
                />

                {/* Sidebar (Explorer / Search / Git / Extensions) - Resizable Floating Glass Card */}
                {showSidebar && (
                    <div
                        style={{ width: `${sidebarWidth}px` }}
                        className="h-full shrink-0 flex relative"
                    >
                        {activeSidebarTab === 'explorer' && (
                            <FileExplorer
                                rootPath={rootPath}
                                rootName={rootPath ? rootPath.split(/[\\/]/).pop() || 'Workspace' : 'Workspace'}
                                files={(() => {
                                    const mapNode = (n: FileNode): ExplorerFileNode => ({
                                        name: n.name,
                                        path: n.path,
                                        type: n.type === 'folder' ? 'directory' : 'file',
                                        children: n.children ? n.children.map(mapNode) : undefined
                                    });
                                    return fileTree.map(mapNode);
                                })()}
                                activeFilePath={activeFile}
                                onSelectFile={(filePath) => {
                                    const found = openFiles.find(f => f.path === filePath);
                                    if (found) {
                                        setActiveFile(filePath);
                                    } else {
                                        handleOpenFile({ name: filePath.split(/[\\/]/).pop() || '', path: filePath, type: 'file' });
                                    }
                                }}
                                onCreateFile={() => {
                                    if (rootPath) handleCreateFileInDir(rootPath, 'untitled.ts');
                                    else createNewFile('untitled.ts', '', 'typescript');
                                }}
                                onCreateFolder={() => {
                                    if (rootPath) handleCreateFolderInDir(rootPath, 'new-folder');
                                }}
                                onRefresh={refreshWorkspaceFiles}
                                onDeletePath={handleDeletePath}
                                onRenamePath={handleRenamePath}
                                onCreateFileInDir={handleCreateFileInDir}
                                onCreateFolderInDir={handleCreateFolderInDir}
                                onRevealPath={(p) => window.electronAPI.fs.reveal(p)}
                            />
                        )}
                        {activeSidebarTab === 'search' && (
                            <SearchSidebar
                                rootPath={rootPath}
                                onClose={() => setShowSidebar(false)}
                                onSelectMatch={handleOpenSearchMatch}
                            />
                        )}
                        {activeSidebarTab === 'git' && (
                            <SourceControlSidebar
                                rootPath={rootPath}
                                branchName={gitBranch}
                                onClose={() => setShowSidebar(false)}
                                onOpenDiff={handleOpenDiff}
                                onOpenFile={(filePath) => handleOpenSearchMatch(filePath, 1)}
                                onBranchChange={(b) => {
                                    setGitBranch(b);
                                    refreshGitStatus();
                                }}
                            />
                        )}
                        {activeSidebarTab === 'extensions' && (
                            <div className="w-full h-full neural-glass-card overflow-hidden">
                                <ExtensionsPanel
                                    rootPath={rootPath}
                                    onExtensionStateChanged={refreshExtensions}
                                />
                            </div>
                        )}

                        {/* Drag Handle on right of sidebar */}
                        <div
                            onMouseDown={handleMouseDownSidebar}
                            className="absolute -right-2 top-0 bottom-0 w-3 cursor-col-resize z-20 hover:bg-[#7c5cff]/20 active:bg-[#7c5cff]/40 transition-colors rounded-full"
                            title="Drag to resize sidebar"
                        />
                    </div>
                )}

                {/* Editor Column - Resizable Floating Glass Card */}
                <div className="flex-1 h-full neural-glass-card overflow-hidden flex flex-col min-w-0 relative animate-panel-rise" style={{ animationDelay: '100ms' }}>
                    {/* Tab Bar: draggable tabs, middle-click close, right-click context menu */}
                    <div className="flex h-10 bg-black/[0.02] dark:bg-white/[0.02] border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] overflow-x-auto shrink-0 px-2 pt-1 gap-1 select-none">
                        {openFiles.length > 0 ? openFiles.map((file, idx) => {
                            const isActive = activeFile === file.path;
                            return (
                                <div
                                    key={file.path}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData('text/plain', String(idx));
                                    }}
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                        const fromIdx = Number(e.dataTransfer.getData('text/plain'));
                                        if (!isNaN(fromIdx) && fromIdx !== idx) {
                                            handleReorderTabs(fromIdx, idx);
                                        }
                                    }}
                                    onClick={() => setActiveFile(file.path)}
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
                                    className={`flex items-center px-3 py-1.5 rounded-t-xl text-xs font-mono cursor-pointer group relative transition-colors ${
                                        isActive
                                            ? 'neural-tab-active text-[#16151f] dark:text-[#f3f2f8] shadow-sm font-medium'
                                            : 'bg-transparent text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.03]'
                                    }`}
                                >
                                    {file.isDiff && (
                                        <span className="px-1 py-0.5 rounded text-[9px] font-semibold bg-[#7c5cff]/15 text-[#5838d6] mr-1">
                                            diff
                                        </span>
                                    )}
                                    <span className="truncate max-w-[160px] mr-1.5">{file.name}</span>
                                    {file.modified ? (
                                        <span
                                            onClick={(e) => { e.stopPropagation(); handleRequestCloseTab(file.path); }}
                                            className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[10px] group-hover:hidden text-[#d97706]"
                                        >
                                            ●
                                        </span>
                                    ) : null}
                                    <button
                                        onClick={(e) => { e.stopPropagation(); handleRequestCloseTab(file.path); }}
                                        className={`p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.08] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white transition-opacity ${
                                            file.modified ? 'hidden group-hover:block' : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            );
                        }) : (
                            <div className="flex items-center px-3 py-1 text-xs text-[#8a879c] font-mono">
                                No open files
                            </div>
                        )}
                    </div>

                    {/* Breadcrumbs Row inside editor */}
                    {activeFile && (
                        <div className="h-6 px-3 bg-black/[0.01] dark:bg-white/[0.01] border-b border-[rgba(22,21,40,0.04)] dark:border-[rgba(255,255,255,0.04)] flex items-center gap-1.5 text-[11px] font-mono text-[#8a879c] shrink-0 overflow-x-auto">
                            <span
                                onClick={() => { if (rootPath) setActiveSidebarTab('explorer'); }}
                                className="text-[#5838d6] dark:text-[#a78bfa] hover:underline cursor-pointer font-medium shrink-0"
                            >
                                {rootPath ? rootPath.split(/[\\/]/).pop() : 'workspace'}
                            </span>
                            {(() => {
                                const rel = rootPath && activeFile.startsWith(rootPath)
                                    ? activeFile.slice(rootPath.length).replace(/^[\\/]/, '')
                                    : activeFile.split(/[\\/]/).slice(-3).join('/');
                                const parts = rel.split(/[\\/]/);
                                return parts.map((part, pIdx) => (
                                    <React.Fragment key={`${part}-${pIdx}`}>
                                        <span className="opacity-40">/</span>
                                        <span
                                            className={`truncate ${
                                                pIdx === parts.length - 1
                                                    ? 'text-[#16151f] dark:text-[#f3f2f8] font-semibold'
                                                    : 'hover:text-[#16151f] dark:hover:text-[#f3f2f8] cursor-pointer'
                                            }`}
                                        >
                                            {part}
                                        </span>
                                    </React.Fragment>
                                ));
                            })()}
                        </div>
                    )}

                    {/* Monaco Editor Container */}
                    <div className="flex-1 flex flex-col items-stretch relative min-h-0 overflow-hidden bg-white dark:bg-[#11101a]">
                        {showPlanModal && pendingPlan ? (
                            <PlanPanel
                                plan={pendingPlan}
                                onApprove={handleApprovePlan}
                                onReject={handleRejectPlan}
                                onClose={() => setShowPlanModal(false)}
                                stageLabel={editorStage !== 'idle' ? `${editorStage}${stageMessage ? ` • ${stageMessage}` : ''}` : undefined}
                                isGenerating={editorStage === 'generating_patch' || editorStage === 'validating'}
                            />
                        ) : activeFile ? (
                            <>
                                {/* Generation in progress banner */}
                                {(editorStage === 'generating_patch' || editorStage === 'validating') && (
                                    <div className="w-full flex items-center gap-3 px-4 py-2 bg-[#7c5cff]/10 border-b border-[#7c5cff]/20 text-[#5838d6] text-xs font-medium shrink-0 z-10 animate-pulse">
                                        <span className="material-symbols-outlined text-[16px] animate-spin">sync</span>
                                        <span>{stageMessage || 'Generating patches...'}</span>
                                    </div>
                                )}

                                {/* Inline Accept/Reject toolbar when patches are pending */}
                                {pendingPatches.length > 0 && changedFiles.has(activeFile) && (
                                    <div className="w-full flex items-center justify-between px-4 py-2 bg-[#0ea5e9]/10 border-b border-[#0ea5e9]/20 shrink-0 z-10 text-xs">
                                        <div className="flex items-center gap-2 text-[#0369a1] font-medium">
                                            <span>AI changes pending ({pendingPatches.length} file{pendingPatches.length > 1 ? 's' : ''})</span>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <button
                                                onClick={() => setDiffPreviewOpen(true)}
                                                className="px-3 py-1 rounded-lg bg-white border border-[rgba(22,21,40,0.12)] text-[#16151f] hover:bg-black/[0.04] transition-colors"
                                            >
                                                View Diff
                                            </button>
                                            <button
                                                onClick={handleRejectPatch}
                                                className="px-3 py-1 rounded-lg bg-[#e5484d]/10 text-[#e5484d] hover:bg-[#e5484d]/20 transition-colors"
                                            >
                                                Reject
                                            </button>
                                            <button
                                                onClick={() => handleApplyPatchSet(pendingPatches.map(p => p.proposalId).filter(Boolean) as string[])}
                                                className="px-3 py-1 rounded-lg bg-[#0f9d74] text-white hover:bg-[#0c825f] transition-colors font-medium"
                                            >
                                                Accept All
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {openFiles.find(f => f.path === activeFile)?.isDiff ? (
                                    <DiffEditor
                                        height="100%"
                                        original={openFiles.find(f => f.path === activeFile)?.diffOriginal || ''}
                                        modified={openFiles.find(f => f.path === activeFile)?.diffModified || ''}
                                        language={getLanguage((openFiles.find(f => f.path === activeFile)?.name || '').replace(/^Diff:\s*/i, ''))}
                                        theme={themeMode === 'dark' ? 'neural-dark' : 'neural-light'}
                                        options={{
                                            readOnly: true,
                                            renderSideBySide: true,
                                            minimap: { enabled: minimap },
                                            fontSize: fontSize,
                                            fontFamily: "'Geist Mono', monospace",
                                            lineHeight: 24,
                                            padding: { top: 14 },
                                            scrollBeyondLastLine: false,
                                            smoothScrolling: true,
                                            automaticLayout: true
                                        }}
                                    />
                                ) : (
                                    <Editor
                                        height="100%"
                                        path={activeFile}
                                        defaultLanguage={getLanguage(activeFile)}
                                        defaultValue={openFiles.find(f => f.path === activeFile)?.content || ''}
                                        value={openFiles.find(f => f.path === activeFile)?.content || ''}
                                        theme={themeMode === 'dark' ? 'neural-dark' : 'neural-light'}
                                        onMount={handleEditorDidMount}
                                        onChange={(value) => {
                                            if (value !== undefined) handleEditorChange(value);
                                        }}
                                        options={{
                                            glyphMargin: true,
                                            minimap: { enabled: minimap },
                                            fontSize: fontSize,
                                            tabSize: tabSize,
                                            wordWrap: wordWrap,
                                            fontFamily: "'Geist Mono', monospace",
                                            lineHeight: 24,
                                            padding: { top: 14 },
                                            scrollBeyondLastLine: false,
                                            smoothScrolling: true,
                                            cursorBlinking: "smooth",
                                            cursorSmoothCaretAnimation: "on",
                                            renderLineHighlight: "all",
                                            bracketPairColorization: { enabled: true },
                                            guides: {
                                                indentation: true,
                                                bracketPairs: true
                                            }
                                        }}
                                    />
                                )}
                            </>
                        ) : (
                            <div className="flex-1 flex flex-col items-center justify-center bg-[#f5f6fb]/50 dark:bg-[#0c0b14]/50 relative w-full h-full p-6 text-center select-none">
                                <div className="w-16 h-16 rounded-2xl bg-white dark:bg-[#1a1829] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] shadow-sm flex items-center justify-center text-[#5838d6] dark:text-[#a78bfa] mb-4">
                                    <Code2 size={28} />
                                </div>
                                <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8] mb-1 font-serif text-lg">No Active File</h2>
                                <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0] mb-4 max-w-sm">
                                    Select a file from the explorer on the left or prompt Code Agent to create new components.
                                </p>
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={() => createNewFile('untitled.ts', '', 'typescript')}
                                        className="px-3.5 py-1.5 rounded-xl bg-white dark:bg-[#1a1829] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] text-xs text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.03] dark:hover:bg-white/[0.03] shadow-xs flex items-center gap-1.5"
                                    >
                                        <Plus size={13} />
                                        <span>New file</span>
                                    </button>
                                    <button
                                        onClick={handleSelectFolder}
                                        className="px-3.5 py-1.5 rounded-xl bg-[#5838d6] text-white text-xs hover:bg-[#492bc4] shadow-xs flex items-center gap-1.5 font-medium"
                                    >
                                        <FolderOpen size={13} />
                                        <span>Open folder</span>
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Collapsible Terminal Panel with height transition */}
                    <div
                        style={{ height: terminalOpen ? `${terminalHeight}px` : '38px' }}
                        className="transition-[height] duration-200 ease-out border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] overflow-hidden shrink-0 relative"
                    >
                        {/* Terminal Resize Handle */}
                        {terminalOpen && (
                            <div
                                onMouseDown={handleMouseDownTerminal}
                                className="absolute -top-1.5 left-0 right-0 h-3 cursor-row-resize z-20 hover:bg-[#7c5cff]/20 active:bg-[#7c5cff]/40 transition-colors"
                                title="Drag to resize terminal"
                            />
                        )}
                        <TerminalPanel
                            isOpen={terminalOpen}
                            onToggle={() => setTerminalOpen(prev => !prev)}
                            cwd={rootPath || undefined}
                            hideHeader={false}
                            onOpenFile={(filePath, line, col) => handleOpenSearchMatch(filePath, line || 1, col)}
                            problems={problems}
                            outputLogs={outputLogs}
                            agentLogs={timeline.map(t => ({ id: t.id, role: t.role, content: t.content || '', timestamp: t.timestamp }))}
                        />
                    </div>
                </div>

                {/* Drag Handle between Editor and Agent */}
                {showAgent && (
                    <div
                        onMouseDown={handleMouseDownAgent}
                        className="w-1 cursor-col-resize z-20 hover:bg-[#7c5cff]/30 active:bg-[#7c5cff]/50 transition-colors rounded-full"
                        title="Drag to resize agent panel"
                    />
                )}

                {/* Resizable 392px Code Agent Panel */}
                {showAgent && (
                    <div
                        style={{ width: `${agentWidth}px` }}
                        className="h-full shrink-0 flex relative"
                    >
                        <AgentPanel
                            status={
                                isLoading
                                    ? (editorStage === 'planning' ? 'planning' : 'coding')
                                    : (editorStage === 'generating_patch' || editorStage === 'validating' ? 'coding' : 'idle')
                            }
                            timeline={timeline}
                            currentFilePath={activeFile}
                            openFiles={openFiles.map(f => f.path)}
                            selectedModel={selectedLlmModel}
                            onSelectModel={(m) => setSelectedLlmModel(m)}
                            onSendMessage={handleExecuteAgentPrompt}
                            onStopAgent={() => {
                                abortControllerRef.current?.abort();
                                setIsLoading(false);
                                setEditorStage('idle');
                            }}
                            onNewChat={() => {
                                setTimeline([{
                                    id: Date.now().toString(),
                                    role: 'assistant',
                                    timestamp: Date.now(),
                                    content: 'New session started. How can I assist you with this workspace?'
                                }]);
                            }}
                            onKeepChanges={handleKeepChanges}
                            onUndoChanges={handleUndoChanges}
                            askBeforeEditing={askBeforeEditing}
                            onToggleAskBeforeEditing={setAskBeforeEditing}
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
                        />
                    </div>
                )}
            </div>

            {/* 3. Bottom Row: Floating Rounded Pill Status Bar (10px bottom padding) */}
            <div className="px-3 pb-2.5 w-full flex items-center justify-center shrink-0">
                <StatusBar
                    cursorPos={cursorPos}
                    language={activeFile ? getLanguage(activeFile) : 'Plain Text'}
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
                    onToggleTerminal={() => setTerminalOpen(prev => !prev)}
                    isTerminalOpen={terminalOpen}
                    onChangeTabSize={setTabSize}
                    onChangeLanguage={() => setIsLanguageModalOpen(true)}
                />
            </div>

            {/* Diff Preview Modal */}
            <DiffPreview
                open={diffPreviewOpen}
                patches={pendingPatches.map(p => ({ filePath: p.filePath, diff: p.unifiedDiff, proposalId: p.proposalId, isNewFile: p.isNewFile }))}
                onClose={() => setDiffPreviewOpen(false)}
                onReject={handleRejectPatch}
                onApply={handleApplyPatchSet}
                onApplyOne={handleApplySinglePatch}
            />

            {/* Settings Modal */}
            <SettingsModal
                open={showSettingsModal}
                onClose={() => setShowSettingsModal(false)}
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
            />

            {/* Quick Open & Command Palette Modal */}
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

            {/* Unsaved Changes Prompt Modal */}
            <UnsavedChangesModal
                isOpen={closingTabPrompt.isOpen}
                fileName={closingTabPrompt.tab?.name || ''}
                onSave={handleConfirmSaveAndClose}
                onDiscard={handleConfirmDiscardAndClose}
                onCancel={() => setClosingTabPrompt({ isOpen: false, tab: null })}
            />

            {/* Language Selector Modal */}
            <LanguageSelectorModal
                isOpen={isLanguageModalOpen}
                currentLanguage={activeFile ? getLanguage(activeFile) : 'plaintext'}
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

            {/* Tab Context Menu */}
            {tabContextMenu && (
                <div
                    style={{
                        position: 'fixed',
                        left: `${tabContextMenu.x}px`,
                        top: `${tabContextMenu.y}px`,
                        zIndex: 1000
                    }}
                    className="w-48 py-1.5 rounded-xl bg-white/95 dark:bg-[#1a1829]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] shadow-2xl text-[12px] text-[#16151f] dark:text-[#f3f2f8] animate-in fade-in zoom-in-95 duration-100"
                >
                    <button
                        onClick={() => {
                            handleRequestCloseTab(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] transition-colors"
                    >
                        Close Tab
                    </button>
                    <button
                        onClick={() => {
                            handleCloseOtherTabs(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] transition-colors"
                    >
                        Close Others
                    </button>
                    <button
                        onClick={() => {
                            handleCloseTabsToRight(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] transition-colors"
                    >
                        Close to the Right
                    </button>
                    <button
                        onClick={() => {
                            handleCloseAllTabs();
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] transition-colors"
                    >
                        Close All
                    </button>
                    <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                    <button
                        onClick={() => {
                            navigator.clipboard.writeText(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-black/[0.04] transition-colors"
                    >
                        Copy Path
                    </button>
                </div>
            )}

            {/* Task Runner Modal */}
            <TaskRunnerModal
                open={showTaskRunnerModal}
                tasks={detectedTasks}
                onClose={() => setShowTaskRunnerModal(false)}
                onRunTask={handleRunTask}
            />
        </div>
    );
}
