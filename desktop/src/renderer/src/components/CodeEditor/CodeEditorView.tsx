import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Check, FolderOpen, ChevronRight, ChevronDown, FileText, Folder, Send, Sparkles, Code2, Wand2, Plus, FilePlus, Save, Copy, Scissors, Clipboard, RotateCcw, RotateCw, Eye, EyeOff, Terminal, Settings, GitBranch } from 'lucide-react';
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
import { computeDiffHunks, applyHunkAcceptance, applyHunkRejection, computeChangedLinesFromHunks, type DiffHunk } from './editor-core/hunkDiff';

import { CustomTitleBar } from './CustomTitleBar';
import { ActivityRail } from './ActivityRail';
import { FileExplorer, FileNode as ExplorerFileNode } from './FileExplorer';
import { AgentPanel, type SendMessageAttachments } from './AgentPanel';
import { StatusBar } from './StatusBar';
import { SearchSidebar } from './SearchSidebar';
import { SourceControlSidebar } from './SourceControlSidebar';
import { GitGraphTab } from './GitGraphTab';
import { SettingsModal } from './SettingsModal';
import { QuickOpenModal, QuickFileItem, PaletteCommand } from './QuickOpenModal';
import { UnsavedChangesModal } from './UnsavedChangesModal';
import { LanguageSelectorModal } from './LanguageSelectorModal';
import { TaskRunnerModal } from './TaskRunnerModal';
import { WorkspaceDiagnosticsModal } from './WorkspaceDiagnosticsModal';
import type { ProblemItem, OutputLogItem } from './TerminalPanel';
import type { DetectedTask } from '../../types/electron';
import { openTab, closeTab, closeOtherTabs, closeTabsToRight, reorderTabs, markTabModified } from './tabManager';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import type { ThemeMode } from '../../theme/tokens';
import type { AgentStatus, TimelineEntry, DiffSummary, PlanStep, FileSnapshot, AgentChatSession, ModelOption, FileChangeRecord, ToolCallItem, ImageAttachment, ContextFileAttachment, PendingCommandApproval } from './codeAgentTypes';
import { AVAILABLE_MODELS } from './codeAgentTypes';
import { api } from '../../lib/api';
import { safeCopyToClipboard } from '../../lib/clipboard';
import { setActiveHtml5DragItem } from './workspaceDrag';
import { safeSet, safeGet, safeRemove } from '../../lib/safeStorage';
import { getLanguageForFile, isBinaryFile } from '../../lib/languageMap';
import { ProjectPagesTabBar, CodeProjectPage } from './ProjectPagesTabBar';
import { NewProjectModal, NewProjectConfig } from './NewProjectModal';
import { NewFileModal } from './NewFileModal';
import { registerLanguageCompletions } from './languages/registerLanguageCompletions';

import './obsidian-pro.css';

function isSamePath(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return a === b;
    if (a === b) return true;
    return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
}

function isFileInProject(filePath?: string | null, projectPath?: string | null): boolean {
    if (!filePath) return false;
    // Scratch tabs or untitled tabs created in memory
    if (filePath.startsWith('untitled') || filePath.startsWith('scratch:') || filePath.startsWith('unsaved/')) return true;
    if (!projectPath) {
        // In a scratch workspace, in-memory files and relative paths belong here, but absolute disk files from foreign projects don't
        const norm = filePath.replace(/\\/g, '/');
        if (/^[a-zA-Z]:\//.test(norm) || norm.startsWith('/')) {
            return false;
        }
        return true;
    }

    const rawTarget = filePath.startsWith('diff://')
        ? filePath.slice('diff://'.length).split('?')[0]
        : filePath;
    const normFile = rawTarget.replace(/\\/g, '/').toLowerCase();
    const normProj = projectPath.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');

    // Must be strictly inside project folder
    return normFile.startsWith(normProj + '/');
}

interface FileNode {
    name: string;
    path: string;
    type: 'file' | 'folder';
    children?: FileNode[];
    expanded?: boolean;
    handle?: FileSystemHandle;
    isIgnored?: boolean;
    isHidden?: boolean;
    isLoaded?: boolean;
    error?: string;
}

function buildVirtualFileTree(files: Array<{ name: string; path: string }>): FileNode[] {
    let tree: FileNode[] = [];
    const insert = (nodes: FileNode[], segs: string[], fullPath: string, prefix: string): FileNode[] => {
        if (segs.length === 0) return nodes;
        const [cur, ...rest] = segs;
        const curPath = prefix ? `${prefix}/${cur}` : cur;
        if (rest.length === 0) {
            if (nodes.some(n => isSamePath(n.path, fullPath))) return nodes;
            return [...nodes, { name: cur, path: fullPath, type: 'file' }];
        }
        const existing = nodes.find(n => n.type === 'folder' && n.name.toLowerCase() === cur.toLowerCase());
        if (existing) {
            return nodes.map(n =>
                n === existing ? { ...n, children: insert(n.children || [], rest, fullPath, curPath), expanded: true } : n
            );
        }
        return [
            ...nodes,
            { name: cur, path: curPath, type: 'folder', expanded: true, isLoaded: true, children: insert([], rest, fullPath, curPath) },
        ];
    };
    const sortTree = (nodes: FileNode[]): FileNode[] =>
        [...nodes]
            .sort((a, b) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name)))
            .map(n => (n.children ? { ...n, children: sortTree(n.children) } : n));
    for (const f of files) {
        const norm = (f.path || '').replace(/\\/g, '/');
        const hasUnsaved = norm.startsWith('unsaved/');
        const stripped = hasUnsaved ? norm.slice('unsaved/'.length) : norm;
        const segs = stripped.split('/').filter(Boolean);
        if (segs.length === 0) continue;
        tree = insert(tree, segs, f.path, hasUnsaved ? 'unsaved' : '');
    }
    return sortTree(tree);
}

function mergePendingFilesIntoTree(
    baseNodes: FileNode[],
    extraPaths: string[],
    projectRoot?: string | null
): FileNode[] {
    if (!projectRoot || extraPaths.length === 0) return baseNodes;
    const sep = projectRoot.includes('\\') || /^[a-zA-Z]:/.test(projectRoot) ? '\\' : '/';
    const normRoot = projectRoot.replace(/[\\/]+$/, '');
    const normRootSlash = normRoot.replace(/\\/g, '/').toLowerCase();

    const sortLevel = (nodes: FileNode[]): FileNode[] =>
        [...nodes].sort((a, b) => {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        });

    let mutated = false;
    const insertSegs = (nodes: FileNode[], segs: string[], parentPath: string): FileNode[] => {
        if (segs.length === 0) return nodes;
        const [cur, ...rest] = segs;
        const curPath = `${parentPath}${sep}${cur}`;
        if (rest.length === 0) {
            if (nodes.some((n) => isSamePath(n.path, curPath) || (n.type === 'file' && n.name.toLowerCase() === cur.toLowerCase()))) {
                return nodes;
            }
            mutated = true;
            return sortLevel([...nodes, { name: cur, path: curPath, type: 'file' }]);
        }
        const existingIdx = nodes.findIndex((n) => n.type === 'folder' && n.name.toLowerCase() === cur.toLowerCase());
        if (existingIdx >= 0) {
            const existing = nodes[existingIdx];
            const nextChildren = insertSegs(existing.children || [], rest, existing.path || curPath);
            if (nextChildren === (existing.children || []) && existing.expanded) {
                return nodes;
            }
            if (nextChildren !== (existing.children || [])) {
                mutated = true;
            }
            return nodes.map((n, i) =>
                i === existingIdx ? { ...n, expanded: true, children: nextChildren } : n
            );
        }
        mutated = true;
        const folderNode: FileNode = {
            name: cur,
            path: curPath,
            type: 'folder',
            expanded: true,
            isLoaded: true,
            children: insertSegs([], rest, curPath),
        };
        return sortLevel([...nodes, folderNode]);
    };

    let result = baseNodes;
    for (const raw of extraPaths) {
        if (!raw || raw.startsWith('diff://') || raw.startsWith('untitled') || raw.startsWith('scratch:') || raw.startsWith('unsaved/')) {
            continue;
        }
        const slash = raw.replace(/\\/g, '/');
        let rel = '';
        if (slash.toLowerCase().startsWith(normRootSlash + '/')) {
            rel = slash.slice(normRootSlash.length + 1);
        } else if (!/^[a-zA-Z]:\//.test(slash) && !slash.startsWith('/')) {
            rel = slash;
        } else {
            continue;
        }
        const segs = rel.split('/').filter(Boolean);
        if (segs.length === 0) continue;
        result = insertSegs(result, segs, normRoot);
    }
    return mutated ? result : baseNodes;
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
    isBinary?: boolean;
}

interface CodeEditorViewProps {
    onClose: () => void;
    initialProjectPath?: string | null;
    isSidebarCollapsed?: boolean;
}

interface MenuItem {
    label: string;
    shortcut?: string;
    action?: () => void;
    divider?: boolean;
    disabled?: boolean;
}

const getLanguage = getLanguageForFile;

// Safe localStorage helper to prevent QuotaExceededError crashes
const safeSetLocalStorage = safeSet;

function createDefaultSession(title?: string, model?: string): AgentChatSession {
    return {
        id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: title || 'Chat 1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        timeline: [
            {
                id: 'init',
                role: 'assistant',
                timestamp: Date.now(),
                content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.'
            }
        ],
        model: model || 'qwen2.5-coder:7b'
    };
}

function serializeOpenFileForStorage(f: {
    name: string;
    path: string;
    language?: string;
    content?: string;
    modified?: boolean;
}, projectRoot?: string | null) {
    const isScratch =
        !projectRoot ||
        f.path.startsWith('unsaved/') ||
        f.path.startsWith('scratch:') ||
        f.path.startsWith('untitled');
    const keepContent = (isScratch || !!f.modified) && !f.path.startsWith('diff://');
    return {
        name: f.name,
        path: f.path,
        language: f.language,
        ...(keepContent && typeof f.content === 'string'
            ? { content: f.content.slice(0, 200000), modified: !!f.modified }
            : {}),
    };
}

function hydrateFilesAndPendingPatches(
    baseFiles: OpenFile[],
    sessions: AgentChatSession[],
    activeSessId: string,
    pageId?: string,
    projectRoot?: string | null
): {
    files: OpenFile[];
    patches: PatchEntry[];
    changedSet: Set<string>;
    changedLinesMap: Record<string, number[]>;
} {
    const files = baseFiles.map((f) => ({ ...f }));
    const patches: PatchEntry[] = [];
    const seenPatchKeys = new Set<string>();

    // 1. Load saved pendingPatches for this workspace if available
    if (pageId) {
        try {
            const raw = safeGet(`neural_code_pending_patches_${pageId}`);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    for (const p of parsed) {
                        if (!p?.filePath || typeof p.patchedContent !== 'string') continue;
                        const k = p.filePath.replace(/\\/g, '/').toLowerCase();
                        if (seenPatchKeys.has(k)) continue;
                        seenPatchKeys.add(k);
                        patches.push(p as PatchEntry);
                    }
                }
            }
        } catch {}
    }

    // 2. Fallback/supplement: inspect active session turns newest -> oldest for latest unaccepted changes
    const activeSess = sessions.find((s) => s.id === activeSessId) || sessions[0];
    const turns = (activeSess?.timeline || []).filter((t) => t.role === 'turn');
    const settledKeys = new Set<string>();
    for (let ti = turns.length - 1; ti >= 0; ti--) {
        const turn = turns[ti];
        for (const fc of turn.fileChanges || []) {
            if (!fc?.filePath) continue;
            const k = fc.filePath.replace(/\\/g, '/').toLowerCase();
            if (fc.status === 'accepted' || fc.status === 'rejected') {
                settledKeys.add(k);
                continue;
            }
            if (settledKeys.has(k) || seenPatchKeys.has(k)) continue;
            if (typeof fc.newContent !== 'string' || !fc.newContent) continue;
            seenPatchKeys.add(k);
            patches.push({
                filePath: fc.filePath,
                originalContent: fc.originalContent || '',
                patchedContent: fc.newContent,
                unifiedDiff: fc.diff || '',
                changedLineNumbers: fc.changedLines || [],
                isNewFile: !!fc.isNew,
                addedLines: fc.added,
                removedLines: fc.removed,
            });
        }
    }

    // 3. Apply pending patch content to any empty/missing virtual scratch files so unsaved code survives restarts
    const changedSet = new Set<string>();
    const changedLinesMap: Record<string, number[]> = {};

    for (const p of patches) {
        const isVirtual =
            p.filePath.startsWith('unsaved/') ||
            p.filePath.startsWith('untitled') ||
            p.filePath.startsWith('scratch:') ||
            !projectRoot;
        const lines =
            p.changedLineNumbers && p.changedLineNumbers.length > 0
                ? p.changedLineNumbers
                : (p.patchedContent || '').split('\n').map((_, i) => i + 1);

        changedSet.add(p.filePath);
        changedLinesMap[p.filePath] = lines;

        if (isVirtual || p.isNewFile || !files.some((f) => isSamePath(f.path, p.filePath))) {
            const idx = files.findIndex((f) => isSamePath(f.path, p.filePath));
            if (idx >= 0) {
                if (!files[idx].content && p.patchedContent) {
                    files[idx] = { ...files[idx], content: p.patchedContent, modified: true };
                }
            } else if (p.patchedContent) {
                const fname = p.filePath.split(/[\\/]/).pop() || p.filePath;
                files.push({
                    path: p.filePath,
                    name: fname,
                    content: p.patchedContent,
                    language: getLanguage(fname),
                    modified: true,
                });
            }
        }
    }

    return { files, patches, changedSet, changedLinesMap };
}

function normalizePathKey(p?: string | null): string {
    if (!p) return '';
    return p.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
}

function loadProjectChatSessions(
    pageId: string,
    projectPath?: string | null,
    projectName?: string | null
): { sessions: AgentChatSession[]; activeSessionId: string } {
    let effectivePath = projectPath;
    let effectiveName = projectName;

    // Resolve path and name from saved project pages if missing
    try {
        const savedPages = safeGet('neural_code_project_pages');
        if (savedPages) {
            const parsedPages: CodeProjectPage[] = JSON.parse(savedPages);
            const found = parsedPages?.find(p => p.id === pageId);
            if (found) {
                if (!effectivePath && found.path) effectivePath = found.path;
                if (!effectiveName && found.name) effectiveName = found.name;
            }
        }
    } catch {}

    const candidateKeys: string[] = [];

    // 1. Project folder path key (most persistent across sessions & tab closes)
    if (effectivePath && effectivePath.trim()) {
        const norm = normalizePathKey(effectivePath);
        candidateKeys.push(`neural_code_chats_path_${norm}`);
    }

    // 2. Specific pageId key
    if (pageId && pageId.trim()) {
        candidateKeys.push(`neural_code_chat_sessions_${pageId}`);
    }

    // 3. Project name key (for scratch workspaces like "Workspace 2")
    if (effectiveName && effectiveName.trim()) {
        const safeName = encodeURIComponent(effectiveName.trim().toLowerCase());
        candidateKeys.push(`neural_code_chats_name_${safeName}`);
    }

    const sanitizeSessions = (list: AgentChatSession[]): AgentChatSession[] =>
        list.map((s) => ({
            ...s,
            timeline: (s.timeline || []).map((t) =>
                t.isWorking ? { ...t, isWorking: false, currentActivity: undefined } : t
            ),
        }));

    // Attempt retrieval from candidate keys
    for (const key of candidateKeys) {
        try {
            const saved = safeGet(key);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed?.sessions) && parsed.sessions.length > 0) {
                    const activeId = parsed.activeSessionId && parsed.sessions.some((s: AgentChatSession) => s.id === parsed.activeSessionId)
                        ? parsed.activeSessionId
                        : parsed.sessions[0].id;
                    return { sessions: sanitizeSessions(parsed.sessions), activeSessionId: activeId };
                }
            }
        } catch {}
    }

    // 4. Fallback: Check inside saved project pages array
    try {
        const savedPages = safeGet('neural_code_project_pages');
        if (savedPages) {
            const parsedPages = JSON.parse(savedPages);
            const foundPage = parsedPages?.find((p: any) =>
                (pageId && p.id === pageId) ||
                (effectivePath && p.path && normalizePathKey(p.path) === normalizePathKey(effectivePath)) ||
                (effectiveName && p.name && p.name.toLowerCase() === effectiveName.toLowerCase())
            );
            if (Array.isArray(foundPage?.chatSessions) && foundPage.chatSessions.length > 0) {
                const activeId = foundPage.activeSessionId || foundPage.chatSessions[0].id;
                return { sessions: sanitizeSessions(foundPage.chatSessions), activeSessionId: activeId };
            }
        }
    } catch {}

    const def = createDefaultSession('Chat 1');
    return { sessions: [def], activeSessionId: def.id };
}

function saveProjectChatSessions(
    pageId: string,
    sessions: AgentChatSession[],
    activeSessionId: string,
    projectPath?: string | null,
    projectName?: string | null
) {
    if (!pageId && !projectPath && !projectName) return;
    try {
        const boundedSessions = (sessions || []).slice(-25).map(s => ({
            ...s,
            timeline: (s.timeline || []).slice(-60).map(t => ({
                ...t,
                content: t.content && t.content.length > 20000
                    ? t.content.slice(0, 20000) + '... [truncated for storage]'
                    : t.content,
                attachedImages: t.attachedImages?.map(img => ({
                    ...img,
                    dataBase64: img.dataBase64.length > 65000 ? '' : img.dataBase64,
                    previewUrl: img.previewUrl.length > 65000 ? '' : img.previewUrl,
                })).filter(img => !!img.previewUrl),
                attachedFiles: t.attachedFiles?.map(cf => ({
                    ...cf,
                    content: cf.content.length > 8000 ? cf.content.slice(0, 8000) : cf.content,
                })),
            }))
        }));

        const payload = JSON.stringify({
            sessions: boundedSessions,
            activeSessionId,
            updatedAt: Date.now()
        });

        // 1. Save by page ID
        if (pageId && pageId.trim()) {
            safeSetLocalStorage(`neural_code_chat_sessions_${pageId}`, payload);
        }

        // 2. Save by project folder path
        if (projectPath && projectPath.trim()) {
            const norm = normalizePathKey(projectPath);
            safeSetLocalStorage(`neural_code_chats_path_${norm}`, payload);
        }

        // 3. Save by project name
        if (projectName && projectName.trim()) {
            const safeName = encodeURIComponent(projectName.trim().toLowerCase());
            safeSetLocalStorage(`neural_code_chats_name_${safeName}`, payload);
        }
    } catch (e) {
        console.warn('[sessions] Failed to persist chat sessions:', e);
    }
}

function CodeEditorViewInner({ onClose, initialProjectPath = null, isSidebarCollapsed = false }: CodeEditorViewProps) {
    const [projectPages, setProjectPages] = useState<CodeProjectPage[]>(() => {
        try {
            const saved = safeGet('neural_code_project_pages');
            if (saved) {
                const parsed: CodeProjectPage[] = JSON.parse(saved);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    // Sanitize: ensure each project page only has files that belong to it
                    return parsed.map(page => {
                        const validFiles = (page.openFiles || []).filter(f => isFileInProject(f.path, page.path));
                        const validActive = page.activeFile && isFileInProject(page.activeFile, page.path)
                            ? page.activeFile
                            : (validFiles.length > 0 ? validFiles[0].path : null);
                        return {
                            ...page,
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
                    const validFiles = (sess.openFiles || []).filter((f: any) => isFileInProject(f?.path, sess.rootPath));
                    return [{
                        id: 'proj-1',
                        name,
                        path: sess.rootPath,
                        openFiles: validFiles,
                        activeFile: sess.activeFile && isFileInProject(sess.activeFile, sess.rootPath) ? sess.activeFile : null,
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
        return [{
            id: 'proj-1',
            name: 'My AI Agent',
            path: 'D:\\All Projects\\My AI Agent',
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
    const [fileTree, setFileTree] = useState<FileNode[]>([]);
    const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
    const [activeFile, setActiveFile] = useState<string | null>(null);
    const [agentMessages, setAgentMessages] = useState<{ role: 'user' | 'agent'; text: string }[]>([
        { role: 'agent', text: 'Hello! I can:\n• Generate new code\n• Explain code\n• Debug & refactor\n\nTry: "create a calculator"' }
    ]);
    const [agentInput, setAgentInput] = useState('');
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
    const [lastRefactorRequest, setLastRefactorRequest] = useState<string>('');
    const [changedFiles, setChangedFiles] = useState<Set<string>>(new Set());
    const [aiChangedLinesByFile, setAiChangedLinesByFile] = useState<Record<string, number[]>>({});
    const rootPathRef = useRef<string | null>(rootPath);
    const openFilesRef = useRef<OpenFile[]>(openFiles);
    const pendingPatchesRef = useRef<PatchEntry[]>(pendingPatches);
    const changedFilesRef = useRef<Set<string>>(changedFiles);
    useEffect(() => { rootPathRef.current = rootPath; }, [rootPath]);
    useEffect(() => { openFilesRef.current = openFiles; }, [openFiles]);
    useEffect(() => { pendingPatchesRef.current = pendingPatches; }, [pendingPatches]);
    useEffect(() => { changedFilesRef.current = changedFiles; }, [changedFiles]);

    // Ensure open or staged AI files always appear in the active disk WORKSPACE tree
    useEffect(() => {
        if (!rootPath) return;
        const extraPaths = [
            ...openFiles.filter((f) => !f.isDiff && isFileInProject(f.path, rootPath)).map((f) => f.path),
            ...pendingPatches.filter((p) => isFileInProject(p.filePath, rootPath)).map((p) => p.filePath),
        ];
        if (extraPaths.length === 0) return;
        setFileTree((prev) => mergePendingFilesIntoTree(prev, extraPaths, rootPath));
    }, [rootPath, openFiles, pendingPatches]);
    const decorationsRef = useRef<string[]>([]);
    const hunkViewZoneIdsRef = useRef<string[]>([]);
    const hunkZoneNodesRef = useRef<Map<string, HTMLElement>>(new Map());
    const syncHunkPositionsRef = useRef<() => void>(() => {});
    const [hunkWidgetPositions, setHunkWidgetPositions] = useState<Array<{ hunk: DiffHunk; top: number; left: number; editorHeight: number }>>([]);
    const [editorMountedSeq, setEditorMountedSeq] = useState(0);
    const inlineProviderDisposableRef = useRef<monaco.IDisposable | null>(null);
    const markerDisposableRef = useRef<monaco.IDisposable | null>(null);
    const monacoApiRef = useRef<typeof monaco>(monaco);
    const abortControllerRef = useRef<AbortController | null>(null);

    // Emit agent working state so sidebar dot displays only when actually doing work
    useEffect(() => {
        const isRunning = isLoading || editorStage === 'planning' || editorStage === 'generating_patch' || editorStage === 'validating';
        window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'coding', isWorking: isRunning } }));
        return () => {
            window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'coding', isWorking: false } }));
        };
    }, [isLoading, editorStage]);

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
    const [gitBranch, setGitBranch] = useState<string>('');
    const [gitSyncCounts, setGitSyncCounts] = useState<{ ahead: number; behind: number }>({ ahead: 0, behind: 0 });
    const [isGitDirty, setIsGitDirty] = useState<boolean>(false);
    const [gitChangeCount, setGitChangeCount] = useState<number>(0);
    const [gitFileStatuses, setGitFileStatuses] = useState<Record<string, 'A' | 'M' | 'U'>>({});
    const [showGitGraph, setShowGitGraph] = useState<boolean>(false);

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
    const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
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
    const [breakpoints, setBreakpoints] = useState<Array<{ filePath: string; line: number; enabled: boolean }>>([]);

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

    const handleMouseDownSidebar = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragStartRef.current = {
            type: 'sidebar',
            startX: e.clientX,
            startY: e.clientY,
            startSidebarW: sidebarWidth,
            startAgentW: agentWidth,
            startTerminalH: terminalHeight,
            currentSidebarW: sidebarWidth,
            currentAgentW: agentWidth,
            currentTerminalH: terminalHeight
        };
        setIsDraggingSidebar(true);
    };

    const handleMouseDownAgent = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragStartRef.current = {
            type: 'agent',
            startX: e.clientX,
            startY: e.clientY,
            startSidebarW: sidebarWidth,
            startAgentW: agentWidth,
            startTerminalH: terminalHeight,
            currentSidebarW: sidebarWidth,
            currentAgentW: agentWidth,
            currentTerminalH: terminalHeight
        };
        setIsDraggingAgent(true);
    };

    const handleMouseDownTerminal = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragStartRef.current = {
            type: 'terminal',
            startX: e.clientX,
            startY: e.clientY,
            startSidebarW: sidebarWidth,
            startAgentW: agentWidth,
            startTerminalH: terminalHeight,
            currentSidebarW: sidebarWidth,
            currentAgentW: agentWidth,
            currentTerminalH: terminalHeight
        };
        setIsDraggingTerminal(true);
    };

    const autoOnlyModel: ModelOption = AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
        id: 'auto',
        name: 'Auto (Smart Route)',
        tag: 'local',
        provider: 'auto',
        capacity: 'Best working model',
    };

    const [selectedLlmModel, setSelectedLlmModel] = useState<string>(() => {
        const saved = localStorage.getItem('codeAgent_llm_model');
        return saved && saved.trim() ? saved : 'auto';
    });
    const selectedLlmModelRef = useRef<string>(selectedLlmModel);
    const handleSelectModel = useCallback((m: string) => {
        selectedLlmModelRef.current = m;
        setSelectedLlmModel(m);
    }, []);
    const [discoveredModels, setDiscoveredModels] = useState<ModelOption[]>([autoOnlyModel]);
    const [modelsLoading, setModelsLoading] = useState<boolean>(false);

    const refreshCodingModels = useCallback(async (): Promise<boolean> => {
        setModelsLoading(true);
        try {
            const r = await fetch('http://localhost:8000/api/coding/models');
            if (!r.ok) return false;
            const data = await r.json();
            if (!data || !Array.isArray(data.models)) return false;

            const byId = new Map<string, ModelOption>();
            byId.set('auto', autoOnlyModel);
            const knownMeta = new Map(AVAILABLE_MODELS.map((m) => [m.id, m]));
            for (const m of data.models) {
                if (!m?.id || m.installed === false || m.available === false || m.retired || m.visionOnly) continue;
                const existing = knownMeta.get(m.id);
                byId.set(m.id, {
                    id: m.id,
                    name: existing?.name || m.name || m.id,
                    tag: m.tag === 'cloud' ? 'cloud' : 'local',
                    provider: m.provider || existing?.provider,
                    vision: typeof m.vision === 'boolean' ? m.vision : existing?.vision,
                    tools: typeof m.tools === 'boolean' ? m.tools : existing?.tools,
                    installed: true,
                    available: true,
                    heavy: Boolean(m.heavy),
                    visionOnly: Boolean(m.visionOnly),
                    capacity: m.capacity || existing?.capacity,
                });
            }
            setDiscoveredModels(Array.from(byId.values()));
            setSelectedLlmModel((prev) => {
                if (!prev || prev === 'auto') {
                    selectedLlmModelRef.current = 'auto';
                    return 'auto';
                }
                if (byId.has(prev)) {
                    selectedLlmModelRef.current = prev;
                    return prev;
                }
                const wasPreset = AVAILABLE_MODELS.some((m) => m.id === prev);
                const resolved = wasPreset ? 'auto' : prev;
                selectedLlmModelRef.current = resolved;
                return resolved;
            });
            return true;
        } catch {
            return false;
        } finally {
            setModelsLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;

        const pollUntilReady = async () => {
            if (cancelled) return;
            const ok = await refreshCodingModels();
            if (!ok && !cancelled && attempt < 6) {
                const delayMs = Math.min(8000, 1500 * Math.pow(1.5, attempt));
                attempt += 1;
                timer = setTimeout(pollUntilReady, delayMs);
            }
        };
        void pollUntilReady();

        const handleFocus = () => {
            void refreshCodingModels();
        };
        window.addEventListener('focus', handleFocus);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            window.removeEventListener('focus', handleFocus);
        };
    }, [refreshCodingModels]);

    useEffect(() => {
        safeSetLocalStorage('obsidian_terminal_height', String(terminalHeight));
        safeSetLocalStorage('neural_code_terminal_height', String(terminalHeight));
    }, [terminalHeight]);

    useEffect(() => {
        selectedLlmModelRef.current = selectedLlmModel;
        safeSetLocalStorage('codeAgent_llm_model', selectedLlmModel);
    }, [selectedLlmModel]);

    useEffect(() => {
        safeSetLocalStorage('obsidian_sidebar_width', String(sidebarWidth));
        safeSetLocalStorage('neural_code_sidebar_width', String(sidebarWidth));
    }, [sidebarWidth]);

    useEffect(() => {
        safeSetLocalStorage('obsidian_agent_width', String(agentWidth));
        safeSetLocalStorage('neural_code_agent_width', String(agentWidth));
    }, [agentWidth]);

    // Derived state
    const currentFile = openFiles.find(f => f.path === activeFile);
    const saveFunctionRef = useRef<() => void>(() => { });
    const activeRunIdRef = useRef<number>(0);
    const hasUserMessages = agentMessages.some(m => m.role === 'user');

    const [cursorPos, setCursorPos] = useState({ line: 1, column: 1 });

    // Multi-session chat state per project page
    const [chatSessions, setChatSessions] = useState<AgentChatSession[]>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        return sessionData.sessions;
    });
    const chatSessionsRef = useRef<AgentChatSession[]>(chatSessions);
    chatSessionsRef.current = chatSessions;

    const [activeSessionId, setActiveSessionId] = useState<string>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        return sessionData.activeSessionId;
    });

    const [timeline, setTimeline] = useState<TimelineEntry[]>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        const curr = sessionData.sessions.find(s => s.id === sessionData.activeSessionId) || sessionData.sessions[0];
        return curr?.timeline && curr.timeline.length > 0 ? curr.timeline : [
            {
                id: 'init',
                role: 'assistant',
                timestamp: Date.now(),
                content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.'
            }
        ];
    });

    // Keep active chat session in sync with timeline and debounce storage persistence
    useEffect(() => {
        if (!activeSessionId) return;
        const currentPage = projectPages.find(p => p.id === activeProjectPageId) || initialActivePage;
        const currentPath = rootPath !== null ? rootPath : currentPage?.path;
        const currentName = currentPage?.name;
        const currentPageId = activeProjectPageId || initialActivePage?.id;

        setChatSessions(prev => {
            const next = prev.map(s => {
                if (s.id === activeSessionId) {
                    let title = s.title;
                    if (s.title.startsWith('Chat ') || s.title === 'New Chat') {
                        const firstUser = timeline.find(t => t.role === 'user');
                        if (firstUser?.content) {
                            title = firstUser.content.slice(0, 24).trim();
                            if (firstUser.content.length > 24) title += '...';
                        }
                    }
                    return {
                        ...s,
                        title,
                        updatedAt: Date.now(),
                        timeline
                    };
                }
                return s;
            });
            chatSessionsRef.current = next;
            return next;
        });

        if (currentPageId) {
            setProjectPages(prev => prev.map(p => {
                if (p.id === currentPageId) {
                    const updatedSessions = (p.chatSessions || [createDefaultSession('Chat 1')]).map(s =>
                        s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
                    );
                    return {
                        ...p,
                        chatSessions: updatedSessions,
                        activeSessionId
                    };
                }
                return p;
            }));
        }

        const persistTimer = window.setTimeout(() => {
            if (currentPageId) {
                saveProjectChatSessions(currentPageId, chatSessionsRef.current, activeSessionId, currentPath, currentName);
            }
        }, 450);
        return () => window.clearTimeout(persistTimer);
    }, [timeline, activeSessionId, activeProjectPageId, rootPath]);

    // Persist active project's chat sessions on window close or component unmount
    useEffect(() => {
        const handleBeforeUnload = () => {
            if (activeProjectPageId) {
                const currentSessions = chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s);
                const activePageObj = projectPages.find(p => p.id === activeProjectPageId);
                saveProjectChatSessions(
                    activeProjectPageId,
                    currentSessions,
                    activeSessionId,
                    rootPath !== null ? rootPath : activePageObj?.path,
                    activePageObj?.name
                );
            }
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            handleBeforeUnload();
        };
    }, [activeProjectPageId, chatSessions, activeSessionId, timeline, rootPath, projectPages]);

    const handleNewChat = useCallback(() => {
        const newSession = createDefaultSession(`Chat ${chatSessions.length + 1}`, selectedLlmModel);
        setChatSessions(prev => {
            const next = [...prev, newSession];
            const pageId = activeProjectPageId || initialActivePage?.id;
            if (pageId) {
                saveProjectChatSessions(pageId, next, newSession.id);
            }
            return next;
        });
        setActiveSessionId(newSession.id);
        setTimeline(newSession.timeline);
    }, [chatSessions.length, selectedLlmModel, activeProjectPageId, initialActivePage?.id]);

    const handleSelectSession = useCallback((sessionId: string) => {
        if (sessionId === activeSessionId) return;
        const target = chatSessions.find(s => s.id === sessionId);
        if (!target) return;
        setChatSessions(prev => {
            const updated = prev.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s);
            const pageId = activeProjectPageId || initialActivePage?.id;
            if (pageId) {
                saveProjectChatSessions(pageId, updated, sessionId);
            }
            return updated;
        });
        setActiveSessionId(sessionId);
        setTimeline(target.timeline || []);
    }, [activeSessionId, chatSessions, timeline, activeProjectPageId, initialActivePage?.id]);

    const handleDeleteSession = useCallback((sessionId: string) => {
        if (chatSessions.length <= 1) return;
        const remaining = chatSessions.filter(s => s.id !== sessionId);
        let nextActiveId = activeSessionId;
        if (sessionId === activeSessionId) {
            nextActiveId = remaining[0].id;
            const nextActive = remaining[0];
            setTimeline(nextActive.timeline || []);
        }
        setChatSessions(remaining);
        setActiveSessionId(nextActiveId);
        const pageId = activeProjectPageId || initialActivePage?.id;
        if (pageId) {
            saveProjectChatSessions(pageId, remaining, nextActiveId);
        }
    }, [chatSessions, activeSessionId, activeProjectPageId, initialActivePage?.id]);

    const handleRenameSession = useCallback((sessionId: string, newTitle: string) => {
        if (!newTitle.trim()) return;
        setChatSessions(prev => {
            const next = prev.map(s => s.id === sessionId ? { ...s, title: newTitle.trim() } : s);
            const pageId = activeProjectPageId || initialActivePage?.id;
            if (pageId) {
                saveProjectChatSessions(pageId, next, activeSessionId);
            }
            return next;
        });
    }, [activeProjectPageId, initialActivePage?.id, activeSessionId]);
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

    // Register monaco themes
    useEffect(() => {
        try {
            registerMonacoThemes(monaco);
            monaco.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
        } catch (e) {
            console.warn('Failed to define neural themes:', e);
        }
    }, [themeMode]);

    // IMPORTANT: No auto-save-to-disk in this editor subsystem.
    // Buffer changes remain in Monaco until user explicitly saves/applies.

    const handleEditorDidMount = (editor: monaco.editor.IStandaloneCodeEditor, monacoInstance?: typeof monaco) => {
        editorRef.current = editor;
        const m = monacoInstance || monaco;
        monacoApiRef.current = m;
        registerMonacoThemes(m);
        registerMonacoThemes(monaco);
        registerLanguageCompletions(m);
        m.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
        markerDisposableRef.current?.dispose();
        markerDisposableRef.current = m.editor.onDidChangeMarkers(() => {
            syncMonacoMarkers(m);
        });
        syncMonacoMarkers(m);
        editor.updateOptions({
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
        editor.layout();
        inlineProviderDisposableRef.current?.dispose();
        inlineProviderDisposableRef.current = registerInlineCompletionProvider(editor);

        editor.onDidChangeCursorPosition((e) => {
            setCursorPos({ line: e.position.lineNumber, column: e.position.column });
        });
        editor.onDidScrollChange(() => {
            syncHunkPositionsRef.current();
        });
        editor.onDidLayoutChange(() => {
            syncHunkPositionsRef.current();
        });
        setEditorMountedSeq((n) => n + 1);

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

        if (activePage && activePage.path) {
            const restoredSessData = loadProjectChatSessions(activePage.id, activePage.path, activePage.name);
            const validFiles = (activePage.openFiles || []).filter(f => isFileInProject(f.path, activePage.path));
            const hydrated = hydrateFilesAndPendingPatches(
                validFiles as OpenFile[],
                restoredSessData.sessions,
                restoredSessData.activeSessionId,
                activePage.id,
                activePage.path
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
            const validActive = activePage.activeFile && isFileInProject(activePage.activeFile, activePage.path)
                ? activePage.activeFile
                : (hydrated.files.length > 0 ? hydrated.files[0].path : null);
            openProjectFolder(activePage.path, hydrated.files, validActive);
        } else if (activePage) {
            setRootPath('');
            const restoredSessData = loadProjectChatSessions(activePage.id, activePage.path, activePage.name);
            const validFiles = ((activePage.openFiles as OpenFile[]) || []).map((f) => ({
                ...f,
                content: typeof f.content === 'string' ? f.content : '',
            }));
            const hydrated = hydrateFilesAndPendingPatches(
                validFiles,
                restoredSessData.sessions,
                restoredSessData.activeSessionId,
                activePage.id,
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
            const nextActive = activePage.activeFile || (hydrated.files.length > 0 ? hydrated.files[0].path : null);
            setActiveFile(nextActive);
            setFileTree(buildVirtualFileTree(hydrated.files));
        } else {
            const defaultPath = 'D:\\All Projects\\My AI Agent';
            openProjectFolder(defaultPath, [], null);
        }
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

                // Strictly filter only files that belong to this project
                const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot));
                const validActive = activeFile && isFileInProject(activeFile, currentRoot) ? activeFile : null;

                const isGenericName = !p.name || p.name === 'Project' || /^Workspace \d+$/i.test(p.name);
                const resolvedName = currentRoot
                    ? (isGenericName ? (currentRoot.split(/[\\/]/).pop() || p.name) : p.name)
                    : p.name;

                return {
                    ...p,
                    path: currentRoot,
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
    }, [openFiles, activeFile, rootPath, agentMessages, activeProjectPageId, sidebarWidth, agentWidth, terminalHeight, showSidebar, showAgent, terminalOpen, isDraggingSidebar, isDraggingAgent, isDraggingTerminal, chatSessions, activeSessionId]);

    const persistProjectPagesNow = useCallback((pagesToSave: CodeProjectPage[], activeIdOverride?: string) => {
        try {
            if (pagesToSave.length > 0) {
                const lightweightPages = pagesToSave.map(p => ({
                    id: p.id,
                    name: p.name,
                    path: p.path,
                    openFiles: (p.openFiles || []).filter(f => isFileInProject(f.path, p.path)).map(f =>
                        serializeOpenFileForStorage(f, p.path)
                    ),
                    activeFile: p.activeFile && isFileInProject(p.activeFile, p.path) ? p.activeFile : null,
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
                safeSetLocalStorage('neural_code_project_pages', JSON.stringify(lightweightPages));
            }
            const idToPersist = activeIdOverride !== undefined ? activeIdOverride : activeProjectPageId;
            if (idToPersist) {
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
            const validFiles = openFiles.filter(f => isFileInProject(f.path, rootPath));
            const validActive = activeFile && isFileInProject(activeFile, rootPath) ? activeFile : null;
            const session = {
                openFiles: validFiles.map(f => ({
                    name: f.name,
                    path: f.path,
                    language: f.language
                })),
                activeFile: validActive,
                rootPath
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
    }, [openFiles, activeFile, rootPath, agentMessages, activeProjectPageId]);

    useEffect(() => {
        messagesScrollRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [agentMessages, isLoading]);

    // Helper to open a project folder given a path
    const openProjectFolder = async (folderPath: string, initialFiles?: OpenFile[], initialActiveFile?: string | null) => {
        try {
            // Save current project history before switching
            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            } else if (activeProjectPageId) {
                saveProjectHistory(activeProjectPageId, agentMessages);
            }

            // Step D: Reset stale workspace state immediately!
            setFileTree([]);
            setRootPath(folderPath);
            setGitBranch('');
            api.workspace?.setActiveRoot?.(folderPath);

            // Notify backend of active root
            try {
                fetch('http://localhost:8000/api/workspace/set-root', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ root: folderPath })
                }).catch(() => {});
            } catch {}

            // Detect project features (depth 3 manifests)
            let projectInfo: any = null;
            try {
                if (api.workspace?.detectProject) {
                    projectInfo = await api.workspace.detectProject(folderPath);
                    setDetectedProject(projectInfo);
                }
            } catch (err) {
                console.warn('Failed to detect project:', err);
            }

            // Load agent project greeting
            loadProjectHistory(folderPath, projectInfo);

            // Restore chat sessions and timeline for this folder if available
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

            // Fetch git status for this workspace root
            try {
                const gitRes = await api.git.status(folderPath);
                if (gitRes.isRepo) {
                    setGitBranch(gitRes.branch || 'main');
                    setGitSyncCounts({ ahead: gitRes.ahead || 0, behind: gitRes.behind || 0 });
                    const totalChanges = (gitRes.staged?.length || 0) + (gitRes.unstaged?.length || 0) + (gitRes.untracked?.length || 0);
                    setGitChangeCount(totalChanges);
                    setIsGitDirty(totalChanges > 0);
                } else {
                    setGitBranch('');
                    setGitSyncCounts({ ahead: 0, behind: 0 });
                    setGitChangeCount(0);
                    setIsGitDirty(false);
                }
            } catch {
                setGitBranch('');
                setGitSyncCounts({ ahead: 0, behind: 0 });
                setGitChangeCount(0);
                setIsGitDirty(false);
            }

            // Strictly filter initialFiles to ONLY those that belong to folderPath!
            const validFiles = (initialFiles || []).filter(f => isFileInProject(f.path, folderPath));
            const validActive = initialActiveFile && isFileInProject(initialActiveFile, folderPath)
                ? initialActiveFile
                : (validFiles.length > 0 ? validFiles[0].path : null);

            // Restore files: prefer validFiles if provided, otherwise restoreSavedTabs
            if (validFiles.length > 0) {
                setOpenFiles(validFiles);
                setActiveFile(validActive);
                if (window.electronAPI?.fs) {
                    for (const f of validFiles) {
                        if (!f.content && f.path) {
                            window.electronAPI.fs.readFile(f.path).then(content => {
                                setOpenFiles(prev => prev.map(item => item.path === f.path ? { ...item, content } : item));
                            }).catch(() => {});
                        }
                    }
                }
            } else {
                setOpenFiles([]);
                setActiveFile(null);
                restoreSavedTabs(folderPath);
            }

            if (window.electronAPI?.fs) {
                let lastError: any = null;

                for (let attempt = 0; attempt < 5; attempt++) {
                    try {
                        const entries = await window.electronAPI.fs.listDir(folderPath);
                        const items: FileNode[] = entries.map((entry: any) => ({
                            name: entry.name,
                            path: entry.path,
                            type: entry.type === 'directory' ? 'folder' : 'file',
                            isIgnored: entry.isIgnored,
                            isHidden: entry.isHidden,
                            isLoaded: false,
                            children: entry.type === 'directory' ? [] : undefined,
                            expanded: false,
                        }));

                        items.sort((a, b) => {
                            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
                        });

                        const stagedForFolder = [
                            ...validFiles.filter(f => !f.isDiff).map(f => f.path),
                            ...pendingPatchesRef.current.filter(p => isFileInProject(p.filePath, folderPath)).map(p => p.filePath),
                        ];
                        setFileTree(mergePendingFilesIntoTree(items, stagedForFolder, folderPath));
                        console.log('✅ Loaded', items.length, 'items from', folderPath);

                        // Load recursive files for quick open (Ctrl+P)
                        if (window.electronAPI?.fs?.listFilesRecursive) {
                            window.electronAPI.fs.listFilesRecursive(folderPath).then(files => {
                                setWorkspaceFiles(files.filter(f => !f.isDirectory));
                            }).catch(err => console.warn('Failed to load recursive files:', err));
                        }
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

                const stagedFallback = [
                    ...validFiles.filter(f => !f.isDiff).map(f => f.path),
                    ...pendingPatchesRef.current.filter(p => isFileInProject(p.filePath, folderPath)).map(p => p.filePath),
                ];
                setFileTree(mergePendingFilesIntoTree(nodes, stagedFallback, folderPath));
                console.log('✅ Loaded', nodes.length, 'items from backend fallback for', folderPath);
            }
        } catch (err) {
            console.error('Failed to open folder:', err);
            setFileTree([]);
        }
    };

    // Project Pages handlers
    const handleSelectProjectPage = async (pageId: string) => {
        if (pageId === activeProjectPageId) return;
        const targetPage = projectPages.find(p => p.id === pageId);
        if (!targetPage) return;

        isSwitchingProjectRef.current = true;
        try {
            // Snapshot current project before switching
            if (activeProjectPageId) {
                saveProjectChatSessions(
                    activeProjectPageId,
                    chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s),
                    activeSessionId,
                    rootPath,
                    projectPages.find(p => p.id === activeProjectPageId)?.name
                );
                setProjectPages(prev => prev.map(p => {
                    if (p.id === activeProjectPageId) {
                        const currentRoot = rootPath !== null ? rootPath : p.path;
                        const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot));
                        const validActive = activeFile && isFileInProject(activeFile, currentRoot) ? activeFile : null;
                        return {
                            ...p,
                            path: currentRoot,
                            name: currentRoot ? (currentRoot.split(/[\\/]/).pop() || p.name) : p.name,
                            openFiles: validFiles.map(f => ({
                                name: f.name,
                                path: f.path,
                                language: f.language,
                                modified: f.modified
                            })),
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

            // Restore target page's layout dimensions from its per-page memory
            if (typeof targetPage.sidebarWidth === 'number' && targetPage.sidebarWidth > 0) {
                setSidebarWidth(Math.max(160, Math.min(600, targetPage.sidebarWidth)));
            } else {
                setSidebarWidth(260);
            }

            if (typeof targetPage.agentWidth === 'number' && targetPage.agentWidth > 0) {
                setAgentWidth(Math.max(240, Math.min(750, targetPage.agentWidth)));
            } else {
                setAgentWidth(320);
            }

            if (typeof targetPage.terminalHeight === 'number' && targetPage.terminalHeight > 0) {
                setTerminalHeight(Math.max(100, Math.min(700, targetPage.terminalHeight)));
            } else {
                setTerminalHeight(320);
            }

            if (typeof targetPage.showSidebar === 'boolean') {
                setShowSidebar(targetPage.showSidebar);
            } else {
                setShowSidebar(true);
            }

            if (typeof targetPage.showAgent === 'boolean') {
                setShowAgent(targetPage.showAgent);
            } else {
                setShowAgent(true);
            }

            if (typeof targetPage.terminalOpen === 'boolean') {
                setTerminalOpen(targetPage.terminalOpen);
            } else {
                setTerminalOpen(false);
            }

            setActiveProjectPageId(pageId);

            // Restore target page's chat sessions and active session's timeline
            const targetSessionData = loadProjectChatSessions(pageId, targetPage.path, targetPage.name);
            setChatSessions(targetSessionData.sessions);
            setActiveSessionId(targetSessionData.activeSessionId);
            const activeSess = targetSessionData.sessions.find(s => s.id === targetSessionData.activeSessionId) || targetSessionData.sessions[0];
            setTimeline(activeSess?.timeline && activeSess.timeline.length > 0 ? activeSess.timeline : [
                {
                    id: 'init',
                    role: 'assistant',
                    timestamp: Date.now(),
                    content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.'
                }
            ]);

            // Reset git state immediately for the target page to prevent cross-project contamination
            setGitBranch('');
            setGitSyncCounts({ ahead: 0, behind: 0 });
            setGitChangeCount(0);
            setIsGitDirty(false);

            // Filter target page's files to ONLY those that belong to targetPage.path
            const targetValidFiles = (targetPage.openFiles || [])
                .filter(f => isFileInProject(f.path, targetPage.path))
                .map(f => ({ ...f, content: typeof f.content === 'string' ? f.content : '' })) as OpenFile[];
            const hydrated = hydrateFilesAndPendingPatches(
                targetValidFiles,
                targetSessionData.sessions,
                targetSessionData.activeSessionId,
                pageId,
                targetPage.path || null
            );
            const targetActive = targetPage.activeFile && isFileInProject(targetPage.activeFile, targetPage.path)
                ? targetPage.activeFile
                : (hydrated.files.length > 0 ? hydrated.files[0].path : null);

            // Immediately update openFiles, activeFile, and pending patches (keep refs in sync before openProjectFolder)
            openFilesRef.current = hydrated.files;
            pendingPatchesRef.current = hydrated.patches;
            changedFilesRef.current = hydrated.changedSet;
            setOpenFiles(hydrated.files);
            setActiveFile(targetActive);
            setPendingPatches(hydrated.patches);
            setChangedFiles(hydrated.changedSet);
            setAiChangedLinesByFile(hydrated.changedLinesMap);
            preEditSnapshotsRef.current.clear();
            hydrated.patches.forEach((p) => {
                preEditSnapshotsRef.current.set(p.filePath, {
                    content: p.originalContent || '',
                    isNew: !!p.isNewFile,
                });
            });

            if (targetPage.path) {
                await openProjectFolder(targetPage.path, hydrated.files, targetActive);
            } else {
                setRootPath('');
                // Populate fileTree preserving nested virtual folders (e.g. lib/index.js)
                setFileTree(buildVirtualFileTree(hydrated.files));
            }
        } finally {
            setTimeout(() => {
                isSwitchingProjectRef.current = false;
            }, 100);
        }
    };

    const handleOpenOrCreateProject = async (folderPath: string) => {
        const existingPage = projectPages.find(p => isSamePath(p.path, folderPath));
        if (existingPage) {
            await handleSelectProjectPage(existingPage.id);
            return;
        }

        // Snapshot current active project before opening new one
        if (activeProjectPageId) {
            saveProjectChatSessions(activeProjectPageId, chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s), activeSessionId);
            setProjectPages(prev => prev.map(p => {
                if (p.id === activeProjectPageId) {
                    const currentRoot = rootPath !== null ? rootPath : p.path;
                    const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot));
                    const validActive = activeFile && isFileInProject(activeFile, currentRoot) ? activeFile : null;
                    return {
                        ...p,
                        path: currentRoot,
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

        // Immediately clear openFiles and activeFile so new project starts with clean workspace
        setOpenFiles([]);
        setActiveFile(null);
        setFileTree([]);
        setRootPath(folderPath);
        setGitBranch('');
        setGitSyncCounts({ ahead: 0, behind: 0 });
        setGitChangeCount(0);
        setIsGitDirty(false);

        const folderName = folderPath.split(/[\\/]/).pop() || 'Project';
        const newPageId = `proj-${Date.now()}`;
        const restored = loadProjectChatSessions(newPageId, folderPath, folderName);
        const activeSess = restored.sessions.find(s => s.id === restored.activeSessionId) || restored.sessions[0];
        saveProjectChatSessions(newPageId, restored.sessions, restored.activeSessionId, folderPath, folderName);
        const newPage: CodeProjectPage = {
            id: newPageId,
            name: folderName,
            path: folderPath,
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
        await openProjectFolder(folderPath, [], null);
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
        if (activeProjectPageId) {
            saveProjectChatSessions(activeProjectPageId, chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s), activeSessionId);
            setProjectPages(prev => prev.map(p => {
                if (p.id === activeProjectPageId) {
                    const currentRoot = rootPath !== null ? rootPath : p.path;
                    const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot));
                    const validActive = activeFile && isFileInProject(activeFile, currentRoot) ? activeFile : null;
                    const isGenericName = !p.name || p.name === 'Project' || /^Workspace \d+$/i.test(p.name);
                    return {
                        ...p,
                        path: currentRoot,
                        name: currentRoot ? (isGenericName ? (currentRoot.split(/[\\/]/).pop() || p.name) : p.name) : p.name,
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

        setOpenFiles([]);
        setActiveFile(null);
        setRootPath('');
        setFileTree([]);
        setGitBranch('');
        setGitSyncCounts({ ahead: 0, behind: 0 });
        setGitChangeCount(0);
        setIsGitDirty(false);

        const pageNum = projectPages.length + 1;
        const workspaceName = `Workspace ${pageNum}`;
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
    };

    const handleCloseProjectPage = (pageId: string) => {
        if (projectPages.length <= 1) return;
        const pageIdx = projectPages.findIndex(p => p.id === pageId);
        if (pageIdx === -1) return;
        const closingPage = projectPages[pageIdx];

        // Before closing, snapshot and persist closing project's chat sessions and state so they are preserved
        if (pageId === activeProjectPageId) {
            const currentSessions = chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s);
            const activePagePath = rootPath !== null ? rootPath : closingPage?.path;
            const activePageName = closingPage?.name;
            saveProjectChatSessions(pageId, currentSessions, activeSessionId, activePagePath, activePageName);
            if (activePagePath) {
                saveProjectHistory(activePagePath, agentMessages);
            } else {
                saveProjectHistory(pageId, agentMessages);
            }
        }

        const nextPages = projectPages.filter(p => p.id !== pageId);
        const nextActive = pageId === activeProjectPageId
            ? nextPages[Math.min(pageIdx, nextPages.length - 1)]
            : undefined;
        setProjectPages(nextPages);
        persistProjectPagesNow(nextPages, nextActive ? nextActive.id : activeProjectPageId);

        // Clean up removed project's transient caches and ensure legacy codeEditorSession cannot resurrect it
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
                    const fallbackPage = nextActive || nextPages.find(p => p.id === activeProjectPageId) || nextPages[0];
                    if (fallbackPage) {
                        safeSetLocalStorage('codeEditorSession', JSON.stringify({
                            openFiles: (fallbackPage.openFiles || []).map(f => ({ name: f.name, path: f.path, language: f.language })),
                            activeFile: fallbackPage.activeFile || null,
                            rootPath: fallbackPage.path || '',
                        }));
                    } else {
                        safeRemove('codeEditorSession');
                    }
                }
            }
        } catch {}

        if (nextActive) {
            handleSelectProjectPage(nextActive.id);
        }
    };

    const handleRenameProjectPage = (pageId: string, newName: string) => {
        setProjectPages(prev => {
            const updated = prev.map(p => p.id === pageId ? { ...p, name: newName } : p);
            persistProjectPagesNow(updated);
            return updated;
        });
    };

    const restoreSavedTabs = async (folderPath: string) => {
        try {
            const saved = localStorage.getItem(`neural_code_tabs_${folderPath}`);
            if (saved) {
                const paths: string[] = JSON.parse(saved);
                for (const p of paths) {
                    if (!isFileInProject(p, folderPath)) continue;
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
            if (isSamePath(node.path, targetPath)) {
                return { ...node, children: newChildren, expanded: true, isLoaded: true, error: undefined };
            }
            if (node.children && node.children.length > 0) {
                return { ...node, children: updateNodeChildrenHelper(node.children, targetPath, newChildren) };
            }
            return node;
        });
    }

    function markNodeErrorHelper(nodes: FileNode[], targetPath: string, errorMsg: string): FileNode[] {
        return nodes.map(node => {
            if (isSamePath(node.path, targetPath)) {
                return { ...node, error: errorMsg, isLoaded: true, children: [] };
            }
            if (node.children && node.children.length > 0) {
                return { ...node, children: markNodeErrorHelper(node.children, targetPath, errorMsg) };
            }
            return node;
        });
    }

    const handleLoadDirectory = async (dirPath: string) => {
        if (!window.electronAPI?.fs) return;
        try {
            const entries = await window.electronAPI.fs.listDir(dirPath);
            const children: FileNode[] = entries.map((entry: any) => ({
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

    const refreshWorkspaceFiles = async () => {
        const activeRoot = rootPathRef.current || rootPath;
        if (!activeRoot) return;
        try {
            if (window.electronAPI?.fs) {
                const entries = await window.electronAPI.fs.listDir(activeRoot);
                const items: FileNode[] = entries.map((entry: any) => ({
                    name: entry.name,
                    path: entry.path,
                    type: entry.type === 'directory' ? 'folder' : 'file',
                    isIgnored: entry.isIgnored,
                    isHidden: entry.isHidden,
                    isLoaded: false,
                    children: entry.type === 'directory' ? [] : undefined,
                    expanded: false,
                }));
                items.sort((a, b) => {
                    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
                });
                const stagedPaths = [
                    ...openFilesRef.current
                        .filter((f) => !f.isDiff && isFileInProject(f.path, activeRoot))
                        .map((f) => f.path),
                    ...pendingPatchesRef.current
                        .filter((p) => isFileInProject(p.filePath, activeRoot))
                        .map((p) => p.filePath),
                ];
                setFileTree(mergePendingFilesIntoTree(items, stagedPaths, activeRoot));

                if (window.electronAPI?.fs?.listFilesRecursive) {
                    const all = await window.electronAPI.fs.listFilesRecursive(activeRoot);
                    setWorkspaceFiles(all.filter(f => !f.isDirectory));
                }
            }
        } catch (e) {
            console.warn('Failed to refresh workspace files:', e);
        }
    };

    const handleOpenFile = async (node: { name: string; path: string; type?: 'file' | 'folder' }) => {
        if (openFiles.some(f => isSamePath(f.path, node.path))) {
            setActiveFile(node.path);
            return;
        }

        // Handle unsaved scratch/untitled files created in memory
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

        // Binary file guard (.apk, .exe, .png, .zip, etc.)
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

    const handleOpenNewFileDialog = (dir?: string | null) => {
        setNewFileTargetDir(dir ?? rootPath ?? null);
        setShowNewFileModal(true);
    };

    const handleConfirmCreateFile = async (fileName: string, language: string, targetDir?: string | null) => {
        setShowNewFileModal(false);
        const effectiveDir = targetDir ?? rootPath ?? null;

        if (effectiveDir && window.electronAPI?.fs?.createFile) {
            // Persistent file on disk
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
            // Scratch / in-memory workspace file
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

        // Persist active project state before switching
        if (activeProjectPageId) {
            saveProjectChatSessions(
                activeProjectPageId,
                chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s),
                activeSessionId
            );
            setProjectPages(prev => prev.map(p => {
                if (p.id === activeProjectPageId) {
                    const currentRoot = rootPath !== null ? rootPath : p.path;
                    const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot));
                    const validActive = activeFile && isFileInProject(activeFile, currentRoot) ? activeFile : null;
                    return {
                        ...p,
                        path: currentRoot,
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
            // Create in-memory scratch workspace with customized name
            setOpenFiles([]);
            setActiveFile(null);
            setRootPath('');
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
            // Create a subfolder named after the project inside the chosen storage location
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

            await handleOpenOrCreateProject(projectDir);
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

    const refreshGitStatus = React.useCallback(async (targetPath?: string) => {
        const pathToCheck = targetPath || rootPath;
        if (!pathToCheck || !api?.git?.status) {
            setGitBranch('');
            setGitSyncCounts({ ahead: 0, behind: 0 });
            setGitChangeCount(0);
            setIsGitDirty(false);
            setGitFileStatuses({});
            return;
        }
        try {
            const res = await api.git.status(pathToCheck);
            if (res.isRepo) {
                setGitBranch(res.branch || 'main');
                setGitSyncCounts({ ahead: res.ahead || 0, behind: res.behind || 0 });
                const totalChanges = (res.staged?.length || 0) + (res.unstaged?.length || 0) + (res.untracked?.length || 0);
                setGitChangeCount(totalChanges);
                setIsGitDirty(totalChanges > 0);

                const baseKey = pathToCheck.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
                const mapKey = (rel: string) => {
                    const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
                    return `${baseKey}/${clean}`;
                };
                const nextStatuses: Record<string, 'A' | 'M' | 'U'> = {};
                for (const item of res.untracked || []) {
                    if (item?.path) nextStatuses[mapKey(item.path)] = 'U';
                }
                for (const item of res.staged || []) {
                    if (item?.path) nextStatuses[mapKey(item.path)] = item.status === 'A' ? 'A' : 'M';
                }
                for (const item of res.unstaged || []) {
                    if (item?.path) nextStatuses[mapKey(item.path)] = item.status === 'A' ? 'A' : 'M';
                }
                setGitFileStatuses(nextStatuses);
            } else {
                setGitBranch('');
                setGitSyncCounts({ ahead: 0, behind: 0 });
                setGitChangeCount(0);
                setIsGitDirty(false);
                setGitFileStatuses({});
            }
        } catch (err) {
            console.error('Failed to update git status in CodeEditorView:', err);
            setGitBranch('');
            setGitSyncCounts({ ahead: 0, behind: 0 });
            setGitChangeCount(0);
            setIsGitDirty(false);
            setGitFileStatuses({});
        }
    }, [rootPath]);

    const handleBranchChange = React.useCallback((b: string) => {
        setGitBranch(prev => {
            if (prev === b) return prev;
            return b;
        });
        if (b) {
            refreshGitStatus();
        }
    }, [refreshGitStatus]);

    const handleInitGit = async () => {
        if (!rootPath || !api?.git?.init) return;
        try {
            const res = await api.git.init(rootPath);
            if (res.success) {
                setGitBranch(res.branch || 'master');
                refreshGitStatus();
            }
        } catch (err) {
            console.error('Failed to init git repository:', err);
        }
    };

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

    useEffect(() => {
        const updateMarkers = () => syncMonacoMarkers(monaco);
        const disposable = monaco.editor.onDidChangeMarkers(updateMarkers);
        updateMarkers();
        return () => disposable.dispose();
    }, [syncMonacoMarkers]);

    // Handle folder selection - delegates to project page creator
    const handleSelectFolder = async () => {
        await handleCreatePageFromFolder();
    };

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
                .filter(f => isFileInProject(f.path, rootPath))
                .map(f => f.path);
            safeSetLocalStorage(`neural_code_tabs_${rootPath}`, JSON.stringify(validPaths));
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
            action: () => handleOpenNewFileDialog()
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
        },
        {
            id: 'developer:show-workspace-state',
            title: 'Developer: Show Workspace State',
            category: 'Developer',
            action: () => setShowDiagnosticsModal(true)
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
                function collect(nodes: FileNode[]) {
                    for (const n of nodes) {
                        allPaths.push(n.path);
                        if (n.children && n.children.length > 0) collect(n.children);
                    }
                }
                collect(fileTree);
                const res = await api.workspace.compareWithDisk({ rootPath, explorerPaths: allPaths });
                if (res.identical) {
                    alert(`✅ Explorer and disk match perfectly! (${res.explorerCount} items inspected, 0 discrepancies)`);
                } else {
                    alert(`⚠️ Differences found:\n${res.discrepancies.join('\n')}`);
                }
            }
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
                            } else if (cmd.command.toLowerCase().includes('graph')) {
                                setShowGitGraph(true);
                            }
                        }
                    });
                }
            }
        }

        baseCmds.push({
            id: 'git.viewGraph',
            title: 'Git Graph: View Git Graph',
            category: 'Git Graph',
            action: () => setShowGitGraph(true)
        });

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

    /** Insert a new (unsaved or workspace) file into the file tree, creating parent folder nodes as needed. */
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

        // Merge into disk WORKSPACE tree cleanly (handles both absolute and project-relative paths)
        setFileTree(prev => mergePendingFilesIntoTree(prev, [filePath], rootPath));
    };

    // Open a file
    const openFile = async (node: FileNode) => {
        if (node.type !== 'file') return;

        // If already open (including unsaved/staged Review buffers), focus existing tab
        const existingOpen = openFiles.find(f => isSamePath(f.path, node.path));
        if (existingOpen) {
            setActiveFile(existingOpen.path);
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
        // Skip legacy uniform highlights when per-hunk inline diff controls manage decorations
        if (!activeFile) return;
        const hasPendingPatch = pendingPatches.some((p) => isSamePath(p.filePath, activeFile));
        if (hasPendingPatch) return;
        const lines = aiChangedLinesByFile[activeFile] || [];
        clearAIDecorations();
        if (lines.length > 0) applyAIDecorations(lines);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeFile, aiChangedLinesByFile, pendingPatches]);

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
            const saveDir = rootPath || 'D:\\All Projects\\My AI Agent';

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
        const activeRoot = rootPathRef.current || rootPath;
        if (!activeRoot) return;

        const collectPendingPaths = () => [
            ...openFilesRef.current
                .filter((f) => !f.isDiff && isFileInProject(f.path, activeRoot))
                .map((f) => f.path),
            ...pendingPatchesRef.current
                .filter((p) => isFileInProject(p.filePath, activeRoot))
                .map((p) => p.filePath),
        ];

        const preserveExpanded = (freshNodes: FileNode[], prevNodes: FileNode[]): FileNode[] => {
            const expandedByPath = new Map<string, FileNode>();
            const walk = (list: FileNode[]) => {
                for (const item of list) {
                    if (item.type === 'folder' && item.expanded) {
                        expandedByPath.set(item.path.replace(/\\/g, '/').toLowerCase(), item);
                        if (item.children) walk(item.children);
                    }
                }
            };
            walk(prevNodes);
            if (expandedByPath.size === 0) return freshNodes;
            return freshNodes.map((n) => {
                if (n.type !== 'folder') return n;
                const old = expandedByPath.get(n.path.replace(/\\/g, '/').toLowerCase());
                return old ? { ...n, expanded: true, isLoaded: old.isLoaded, children: old.children || n.children } : n;
            });
        };

        try {
            // Use Electron API if available
            if (window.electronAPI?.fs) {
                const entries = await window.electronAPI.fs.listDir(activeRoot);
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

                const stagedPaths = collectPendingPaths();
                setFileTree((prev) =>
                    mergePendingFilesIntoTree(preserveExpanded(children, prev), stagedPaths, activeRoot)
                );
                console.log('📁 File tree refreshed:', children.length, 'items (+ staged:', stagedPaths.length, ')');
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
                const stagedPaths = collectPendingPaths();
                setFileTree((prev) =>
                    mergePendingFilesIntoTree(preserveExpanded(children, prev), stagedPaths, activeRoot)
                );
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
        return nodes.map((node) => {
            const matchedPatch = node.type === 'file'
                ? pendingPatches.find((p) => isSamePath(p.filePath, node.path))
                : undefined;
            const isChanged = node.type === 'file' && (
                !!matchedPatch || Array.from(changedFiles).some((p) => isSamePath(p, node.path))
            );
            const isAddedBadge = !!matchedPatch?.isNewFile;

            return (
            <div key={node.path} className="flex flex-col">
                <div
                    className={`flex items-center py-1.5 px-4 cursor-pointer transition-all duration-200 border-l-2 ${isSamePath(activeFile, node.path)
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
                    {isChanged && (
                        <span
                            className={`ml-auto shrink-0 w-4 h-4 rounded flex items-center justify-center text-[10px] font-bold border ${
                                isAddedBadge
                                    ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25'
                                    : 'bg-amber-500/15 text-amber-400 border-amber-500/25'
                            }`}
                            title={isAddedBadge ? 'New file (pending review)' : 'AI changes pending'}
                        >
                            {isAddedBadge ? 'A' : 'M'}
                        </span>
                    )}
                </div>
                {node.type === 'folder' && node.expanded && node.children && (
                    <div className="flex flex-col">
                        {renderTree(node.children, level + 1)}
                    </div>
                )}
            </div>
            );
        });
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

    const handleExecuteAgentPrompt = async (
        promptText: string,
        options?: {
            baseTimeline?: TimelineEntry[];
            openFilesOverride?: OpenFile[];
            images?: ImageAttachment[];
            contextFiles?: ContextFileAttachment[];
            modelOverride?: string;
        }
    ) => {
        if (!promptText.trim() && !(options?.images?.length) && !(options?.contextFiles?.length)) return;

        const runId = ++activeRunIdRef.current;
        const baseTimeline = options?.baseTimeline ?? timeline;
        const now = Date.now();
        const userEntry: TimelineEntry = {
            id: `${now}-user`,
            role: 'user',
            timestamp: now,
            content: promptText,
            attachedImages: options?.images,
            attachedFiles: options?.contextFiles,
        };
        const turnId = `${now}-turn`;
        const initialTurn: TimelineEntry = {
            id: turnId,
            role: 'turn',
            timestamp: now,
            startedAt: now,
            isWorking: true,
            currentActivity: 'Shilpi is analysing workspace...',
            tools: [],
            steps: [],
            fileChanges: [],
            preTurnFiles: [],
        };

        setTimeline([...baseTimeline, userEntry, initialTurn]);
        setIsLoading(true);
        setEditorStage('planning');

        const turnPreFiles = new Map<string, { path: string; content: string; isNew: boolean }>();
        const recordTurnSnapshot = (fc: FileChangeRecord) => {
            const key = fc.filePath.replace(/\\/g, '/').toLowerCase();
            if (!turnPreFiles.has(key)) {
                turnPreFiles.set(key, {
                    path: fc.filePath,
                    content: fc.originalContent || '',
                    isNew: !!fc.isNew,
                });
            }
        };

        const updateTurn = (updater: (t: TimelineEntry) => TimelineEntry) => {
            if (activeRunIdRef.current !== runId) return;
            setTimeline((prev) => prev.map((item) => (item.id === turnId ? updater(item) : item)));
        };

        const historyForApi = baseTimeline
            .filter((t) => t.role === 'user' || t.role === 'turn' || t.role === 'assistant')
            .slice(-6)
            .map((t) => {
                let raw = (t.summary || t.content || '').trim();
                if (t.role !== 'user') {
                    raw = raw.split('**What changed & how:**')[0].trim();
                }
                return {
                    role: t.role === 'user' ? 'user' : 'assistant',
                    content: raw.slice(0, 1000),
                };
            })
            .filter((h) => {
                if (!h.content) return false;
                if (h.role === 'user') return true;
                const low = h.content.toLowerCase();
                return !(
                    low.includes('integrity hook rejected') ||
                    low.includes('execution and integrity') ||
                    low.includes('kept your existing code untouched') ||
                    low.includes("i'm sorry, but i can't assist") ||
                    low.includes('could not generate valid file edits')
                );
            });

        const sourceFiles = options?.openFilesOverride ?? projectOpenFiles;
        const scopedFiles = sourceFiles.filter((f) => !f.isDiff && !f.isBinary);

        try {
            const controller = new AbortController();
            abortControllerRef.current = controller;

            const response = await fetch('http://localhost:8000/api/coding/run-stream', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    instruction: promptText,
                    model_name: options?.modelOverride || selectedLlmModelRef.current || selectedLlmModel,
                    workspace_root: rootPath || undefined,
                    active_file: effectiveActiveFile || undefined,
                    open_files: scopedFiles.map((f) => ({
                        path: f.path,
                        content: f.content,
                        language: f.language,
                    })),
                    images: (options?.images || []).map((img) => ({
                        name: img.name,
                        mime_type: img.mimeType,
                        data_base64: img.dataBase64,
                    })),
                    context_files: (options?.contextFiles || []).map((cf) => ({
                        path: cf.path,
                        name: cf.name,
                        content: cf.content,
                        language: cf.language,
                    })),
                    history: historyForApi,
                    ask_before_editing: askBeforeEditing,
                    auto_approve_commands: autoApproveCommands,
                }),
            });

            if (!response.ok || !response.body) {
                const errText = await response.text().catch(() => '');
                throw new Error(errText || `Server responded with ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let receivedFinal = false;

            const processEvent = (ev: any) => {
                if (!ev || typeof ev !== 'object') return;
                if (ev.type === 'status') {
                    setEditorStage(ev.phase === 'editing' ? 'generating_patch' : 'planning');
                    updateTurn((t) => ({ ...t, currentActivity: ev.text || t.currentActivity }));
                } else if (ev.type === 'thought') {
                    updateTurn((t) => ({
                        ...t,
                        thoughtText: t.thoughtText ? `${t.thoughtText}\n${ev.text}` : ev.text,
                        thinkingMs: (t.thinkingMs || 0) + (ev.duration_ms || 0),
                    }));
                } else if (ev.type === 'task_update' && Array.isArray(ev.tasks)) {
                    updateTurn((t) => ({ ...t, steps: ev.tasks }));
                } else if (ev.type === 'tool_start') {
                    const item: ToolCallItem = {
                        id: ev.id,
                        tool: ev.tool,
                        label: ev.label || ev.tool,
                        target: ev.target || '',
                        status: 'running',
                        startedAt: Date.now(),
                    };
                    updateTurn((t) => ({ ...t, tools: [...(t.tools || []), item] }));
                } else if (ev.type === 'tool_done') {
                    const finishedAt = Date.now();
                    updateTurn((t) => {
                        const existing = t.tools || [];
                        const found = existing.some((x) => x.id === ev.id);
                        const nextTools = found
                            ? existing.map((x) =>
                                x.id === ev.id
                                    ? {
                                        ...x,
                                        status: ev.status || 'done',
                                        added: ev.added ?? x.added,
                                        removed: ev.removed ?? x.removed,
                                        detail: ev.detail ?? x.detail,
                                        durationMs: typeof ev.duration_ms === 'number'
                                            ? ev.duration_ms
                                            : x.startedAt
                                            ? Math.max(1, finishedAt - x.startedAt)
                                            : x.durationMs,
                                    }
                                    : x
                            )
                            : [...existing, {
                                id: ev.id,
                                tool: ev.tool,
                                label: ev.label || ev.tool,
                                target: ev.target || '',
                                status: ev.status || 'done',
                                durationMs: typeof ev.duration_ms === 'number' ? ev.duration_ms : undefined,
                                added: ev.added,
                                removed: ev.removed,
                                detail: ev.detail,
                            }];
                        return { ...t, tools: nextTools };
                    });
                } else if (ev.type === 'terminal_cmd') {
                    setTerminalOpen(true);
                    window.dispatchEvent(new CustomEvent('shilpi:terminal-run', { detail: ev }));
                } else if (ev.type === 'command_approval' && ev.approval_id) {
                    setPendingCommandApproval({
                        approvalId: ev.approval_id,
                        command: ev.command || '',
                        cwd: ev.cwd,
                        reason: ev.reason,
                        isScratch: !!ev.is_scratch,
                    });
                    updateTurn((t) => ({
                        ...t,
                        currentActivity: 'Waiting for terminal permission...',
                    }));
                } else if (ev.type === 'file_change' && ev.file) {
                    const f = ev.file;
                    const fc: FileChangeRecord = {
                        filePath: f.file_path,
                        name: f.name,
                        relPath: f.rel_path,
                        isNew: !!f.is_new,
                        originalContent: f.original_content || '',
                        newContent: f.new_content || '',
                        diff: f.diff || '',
                        added: f.added || 0,
                        removed: f.removed || 0,
                        changedLines: f.changed_lines || [],
                        status: 'pending',
                    };
                    recordTurnSnapshot(fc);
                    applyFileChangeToEditor(fc);
                    updateTurn((t) => {
                        const existing = t.fileChanges || [];
                        const idx = existing.findIndex((x) => isSamePath(x.filePath, fc.filePath));
                        const nextFiles = idx >= 0 ? existing.map((x, i) => (i === idx ? fc : x)) : [...existing, fc];
                        return {
                            ...t,
                            fileChanges: nextFiles,
                            preTurnFiles: Array.from(turnPreFiles.values()),
                            totalAdded: nextFiles.reduce((a, b) => a + b.added, 0),
                            totalRemoved: nextFiles.reduce((a, b) => a + b.removed, 0),
                        };
                    });
                } else if (ev.type === 'final') {
                    receivedFinal = true;
                    const finalFiles: FileChangeRecord[] = Array.isArray(ev.files_changed)
                        ? ev.files_changed.map((f: any) => ({
                            filePath: f.file_path,
                            name: f.name,
                            relPath: f.rel_path,
                            isNew: !!f.is_new,
                            originalContent: f.original_content || '',
                            newContent: f.new_content || '',
                            diff: f.diff || '',
                            added: f.added || 0,
                            removed: f.removed || 0,
                            changedLines: f.changed_lines || [],
                            status: 'pending' as const,
                        }))
                        : [];
                    finalFiles.forEach((fc) => {
                        recordTurnSnapshot(fc);
                        applyFileChangeToEditor(fc);
                    });
                    updateTurn((t) => ({
                        ...t,
                        isWorking: false,
                        currentActivity: undefined,
                        summary: ev.summary || t.summary || 'Completed.',
                        steps: Array.isArray(ev.tasks) ? ev.tasks : t.steps,
                        fileChanges: finalFiles.length > 0 ? finalFiles : (t.fileChanges || []),
                        preTurnFiles: Array.from(turnPreFiles.values()),
                        totalAdded: ev.total_added ?? t.totalAdded ?? 0,
                        totalRemoved: ev.total_removed ?? t.totalRemoved ?? 0,
                        thinkingMs: ev.duration_ms ?? t.thinkingMs,
                        thoughtText: ev.thought_text || t.thoughtText,
                        modelUsed: ev.model_used || t.modelUsed,
                    }));
                    if (activeRunIdRef.current === runId) setEditorStage('idle');
                } else if (ev.type === 'error') {
                    receivedFinal = true;
                    if (activeRunIdRef.current !== runId) return;
                    updateTurn((t) => ({ ...t, isWorking: false, currentActivity: undefined }));
                    setTimeline((prev) => [
                        ...prev,
                        {
                            id: `${Date.now()}-err`,
                            role: 'error',
                            timestamp: Date.now(),
                            errorDetails: {
                                code: ev.code || 500,
                                title: ev.title || 'Coding hook error',
                                message: ev.message || 'Model execution failed.',
                                suggestedModel: ev.suggested_model || 'phi3:mini',
                                raw: ev.message,
                            },
                        },
                    ]);
                    setEditorStage('error');
                    void refreshCodingModels();
                }
            };

            while (true) {
                if (activeRunIdRef.current !== runId) break;
                const { value, done } = await reader.read();
                if (done) break;
                if (activeRunIdRef.current !== runId) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const rawLine of lines) {
                    const trimmed = rawLine.trim();
                    if (!trimmed) continue;
                    try {
                        processEvent(JSON.parse(trimmed));
                    } catch {
                        // ignore partial line
                    }
                }
            }
            if (activeRunIdRef.current === runId && buffer.trim()) {
                try {
                    processEvent(JSON.parse(buffer.trim()));
                } catch {}
            }
            if (activeRunIdRef.current === runId && !receivedFinal) {
                updateTurn((t) => ({ ...t, isWorking: false, currentActivity: undefined }));
            }
        } catch (err: any) {
            if (activeRunIdRef.current !== runId) return;
            if (err.name === 'AbortError') {
                updateTurn((t) => ({
                    ...t,
                    isWorking: false,
                    currentActivity: undefined,
                    summary: t.summary || 'Stopped by user.',
                }));
                setEditorStage('idle');
                return;
            }

            const raw = err.message || '';
            let code = 500;
            let title = 'Model unavailable';
            let suggestedModel = 'phi3:mini';

            if (raw.includes('410') || raw.toLowerCase().includes('retired')) {
                code = 410;
                title = 'Model retired';
                const match = raw.match(/Try\s+([\w\.\-:]+)/i);
                if (match && match[1]) suggestedModel = match[1];
            } else if (raw.toLowerCase().includes('more system memory') || raw.toLowerCase().includes('insufficient memory')) {
                code = 507;
                title = 'Insufficient system memory';
            } else if (raw.includes('404')) {
                code = 404;
                title = 'Model not installed';
            } else if (raw.toLowerCase().includes('fetch') || raw.toLowerCase().includes('connect')) {
                code = 503;
                title = 'Server unreachable';
            }

            updateTurn((t) => ({ ...t, isWorking: false, currentActivity: undefined }));
            setTimeline((prev) => [...prev, {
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
            setEditorStage('error');
        } finally {
            if (activeRunIdRef.current === runId) {
                setIsLoading(false);
                setPendingCommandApproval(null);
                abortControllerRef.current = null;
                if (rootPath) {
                    refreshFileTree();
                    void refreshGitStatus();
                }
            }
        }
    };

    const handleCommandDecision = async (approvalId: string, decision: 'allow' | 'always' | 'reject') => {
        setPendingCommandApproval(null);
        if (decision === 'always') {
            setAutoApproveCommands(true);
        }
        try {
            await fetch('http://localhost:8000/api/coding/command-decision', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ approval_id: approvalId, decision }),
            });
        } catch (err) {
            console.warn('[coding] Failed to deliver command decision:', err);
        }
    };

    const handleRedoFromMessage = async (userMessageId: string) => {
        const msgIdx = timeline.findIndex((t) => t.id === userMessageId && t.role === 'user');
        if (msgIdx < 0) return;
        const promptText = (timeline[msgIdx].content || '').trim();
        if (!promptText) return;

        // Cancel any running stream first before incrementing runId inside execute
        activeRunIdRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;

        // Roll back every file change made at or after this user message (newest -> oldest)
        const rollbackMap = new Map<string, { path: string; content: string; isNew: boolean }>();
        const affectedTurns = timeline.slice(msgIdx).filter((t) => t.role === 'turn');
        for (let i = affectedTurns.length - 1; i >= 0; i--) {
            const turn = affectedTurns[i];
            const snaps =
                turn.preTurnFiles && turn.preTurnFiles.length > 0
                    ? turn.preTurnFiles
                    : (turn.fileChanges || []).map((fc) => ({
                          path: fc.filePath,
                          content: fc.originalContent || '',
                          isNew: !!fc.isNew,
                      }));
            for (const snap of snaps) {
                const key = snap.path.replace(/\\/g, '/').toLowerCase();
                rollbackMap.set(key, {
                    path: snap.path,
                    content: snap.content || '',
                    isNew: !!snap.isNew,
                });
            }
        }

        // Also include any active pendingPatches not already covered (e.g. legacy/unpersisted patches)
        for (const p of pendingPatches) {
            const key = p.filePath.replace(/\\/g, '/').toLowerCase();
            if (!rollbackMap.has(key)) {
                const snap = preEditSnapshotsRef.current.get(p.filePath);
                rollbackMap.set(key, {
                    path: p.filePath,
                    content: snap ? snap.content : p.originalContent || '',
                    isNew: snap ? !!snap.isNew : !!p.isNewFile,
                });
            }
        }

        let updatedOpenFiles = [...openFiles];
        for (const snap of rollbackMap.values()) {
            const fp = snap.path;
            const isVirtual = fp.startsWith('unsaved/') || fp.startsWith('untitled') || fp.startsWith('scratch:');
            updatedOpenFiles = updatedOpenFiles.filter((f) => f.path !== `diff://${fp}?agent=1`);

            if (snap.isNew) {
                updatedOpenFiles = updatedOpenFiles.filter((f) => !isSamePath(f.path, fp));
                if (!isVirtual && rootPath) {
                    try {
                        if (window.electronAPI?.fs?.delete) {
                            await window.electronAPI.fs.delete(fp);
                        } else {
                            await saveFileToBackend(fp, '');
                        }
                    } catch {}
                }
            } else {
                updatedOpenFiles = updatedOpenFiles.map((f) =>
                    isSamePath(f.path, fp) ? { ...f, content: snap.content, modified: false } : f
                );
                if (!isVirtual && rootPath) {
                    try {
                        await saveFileToBackend(fp, snap.content);
                    } catch {}
                }
            }

            Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                if (isSamePath(k, fp)) preEditSnapshotsRef.current.delete(k);
            });
        }

        setOpenFiles(updatedOpenFiles);
        setPendingPatches((prev) =>
            prev.filter((p) => !rollbackMap.has(p.filePath.replace(/\\/g, '/').toLowerCase()))
        );
        setChangedFiles((prev) => {
            const next = new Set<string>();
            prev.forEach((p) => {
                if (!rollbackMap.has(p.replace(/\\/g, '/').toLowerCase())) next.add(p);
            });
            return next;
        });
        setAiChangedLinesByFile((prev) => {
            const next: Record<string, number[]> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (!rollbackMap.has(k.replace(/\\/g, '/').toLowerCase())) next[k] = v;
            }
            return next;
        });
        clearAIDecorations();
        setDiffPreviewOpen(false);
        if (rootPath) refreshFileTree();

        const rolledBackProjectFiles = rootPath
            ? updatedOpenFiles.filter((f) => isFileInProject(f.path, rootPath))
            : updatedOpenFiles;
        const truncatedTimeline = timeline.slice(0, msgIdx);
        const origUserMsg = timeline[msgIdx];

        await handleExecuteAgentPrompt(promptText, {
            baseTimeline: truncatedTimeline,
            openFilesOverride: rolledBackProjectFiles,
            images: origUserMsg.attachedImages,
            contextFiles: origUserMsg.attachedFiles,
        });
    };

    const markTimelineFilesStatus = (nextStatus: 'accepted' | 'rejected', singlePath?: string) => {
        setTimeline((prev) =>
            prev.map((item) => {
                if (item.role !== 'turn' || !item.fileChanges || item.fileChanges.length === 0) return item;
                let touched = false;
                const updatedChanges = item.fileChanges.map((fc) => {
                    if (fc.status !== 'pending') return fc;
                    if (!singlePath || isSamePath(fc.filePath, singlePath)) {
                        touched = true;
                        return { ...fc, status: nextStatus };
                    }
                    return fc;
                });
                return touched ? { ...item, fileChanges: updatedChanges } : item;
            })
        );
    };

    const handleKeepChanges = async () => {
        for (const p of pendingPatches) {
            const isVirtual = p.filePath.startsWith('unsaved/') || p.filePath.startsWith('untitled') || p.filePath.startsWith('scratch:');
            if (!isVirtual && rootPath) {
                await saveFileToBackend(p.filePath, p.patchedContent);
            }
        }
        markTimelineFilesStatus('accepted');
        setOpenFiles((prev) => {
            const next = prev
                .filter((f) => !(f.isDiff && f.path.includes('?agent=1')))
                .map((f) => {
                    const isVirtual = f.path.startsWith('unsaved/') || f.path.startsWith('untitled') || f.path.startsWith('scratch:');
                    return !isVirtual && pendingPatches.some((p) => isSamePath(p.filePath, f.path))
                        ? { ...f, modified: false }
                        : f;
                });
            openFilesRef.current = next;
            return next;
        });
        pendingPatchesRef.current = [];
        changedFilesRef.current = new Set();
        setPendingPatches([]);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        clearAIDecorations();
        preEditSnapshotsRef.current.clear();
        setDiffPreviewOpen(false);
        if (rootPath) refreshFileTree();
    };

    const handleUndoChanges = async () => {
        const patchesToRevert = [...pendingPatches];
        for (const p of patchesToRevert) {
            const fp = p.filePath;
            const snap = preEditSnapshotsRef.current.get(fp);
            const isNew = snap ? snap.isNew : !!p.isNewFile;
            const orig = snap ? snap.content : p.originalContent;
            const isVirtual = fp.startsWith('unsaved/') || fp.startsWith('untitled') || fp.startsWith('scratch:');

            if (isNew) {
                setOpenFiles((prev) => {
                    const next = prev.filter((f) => !isSamePath(f.path, fp) && f.path !== `diff://${fp}?agent=1`);
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    try {
                        if (window.electronAPI?.fs?.delete) {
                            await window.electronAPI.fs.delete(fp);
                        } else {
                            await saveFileToBackend(fp, '');
                        }
                    } catch {
                        try {
                            await saveFileToBackend(fp, '');
                        } catch {}
                    }
                }
            } else {
                setOpenFiles((prev) => {
                    const next = prev
                        .filter((f) => f.path !== `diff://${fp}?agent=1`)
                        .map((f) => (isSamePath(f.path, fp) ? { ...f, content: orig, modified: false } : f));
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    await saveFileToBackend(fp, orig);
                }
            }
        }
        markTimelineFilesStatus('rejected');
        pendingPatchesRef.current = [];
        changedFilesRef.current = new Set();
        setPendingPatches([]);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        clearAIDecorations();
        preEditSnapshotsRef.current.clear();
        setDiffPreviewOpen(false);
        if (rootPath) refreshFileTree();
    };

    const handleAcceptSingleFile = async (filePath: string) => {
        const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
        if (!patch) return;
        const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');
        if (!isVirtual && rootPath) {
            await saveFileToBackend(patch.filePath, patch.patchedContent);
        }
        markTimelineFilesStatus('accepted', filePath);
        setOpenFiles((prev) => {
            const next = prev
                .filter((f) => f.path !== `diff://${patch.filePath}?agent=1`)
                .map((f) => (!isVirtual && isSamePath(f.path, filePath) ? { ...f, modified: false } : f));
            openFilesRef.current = next;
            return next;
        });
        setPendingPatches((prev) => {
            const next = prev.filter((p) => !isSamePath(p.filePath, filePath));
            pendingPatchesRef.current = next;
            return next;
        });
        setChangedFiles((prev) => {
            const next = new Set<string>();
            prev.forEach((p) => {
                if (!isSamePath(p, filePath)) next.add(p);
            });
            changedFilesRef.current = next;
            return next;
        });
        setAiChangedLinesByFile((prev) => {
            const next: Record<string, number[]> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (!isSamePath(k, filePath)) next[k] = v;
            }
            return next;
        });
        Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
            if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
        });
        if (activeFile && isSamePath(activeFile, filePath)) clearAIDecorations();
        if (rootPath) refreshFileTree();
    };

    const handleRejectSingleFile = async (filePath: string) => {
        const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
        if (!patch) return;
        const snap = preEditSnapshotsRef.current.get(patch.filePath) ?? preEditSnapshotsRef.current.get(filePath);
        const isNew = snap ? snap.isNew : !!patch.isNewFile;
        const orig = snap ? snap.content : patch.originalContent;
        const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');

        if (isNew) {
            setOpenFiles((prev) => {
                const next = prev.filter((f) => !isSamePath(f.path, filePath) && f.path !== `diff://${patch.filePath}?agent=1`);
                openFilesRef.current = next;
                return next;
            });
            if (!isVirtual && rootPath) {
                try {
                    if (window.electronAPI?.fs?.delete) {
                        await window.electronAPI.fs.delete(patch.filePath);
                    } else {
                        await saveFileToBackend(patch.filePath, '');
                    }
                } catch {}
            }
        } else {
            setOpenFiles((prev) => {
                const next = prev
                    .filter((f) => f.path !== `diff://${patch.filePath}?agent=1`)
                    .map((f) => (isSamePath(f.path, filePath) ? { ...f, content: orig, modified: false } : f));
                openFilesRef.current = next;
                return next;
            });
            if (!isVirtual && rootPath) {
                await saveFileToBackend(patch.filePath, orig);
            }
        }
        markTimelineFilesStatus('rejected', filePath);
        setPendingPatches((prev) => {
            const next = prev.filter((p) => !isSamePath(p.filePath, filePath));
            pendingPatchesRef.current = next;
            return next;
        });
        setChangedFiles((prev) => {
            const next = new Set<string>();
            prev.forEach((p) => {
                if (!isSamePath(p, filePath)) next.add(p);
            });
            changedFilesRef.current = next;
            return next;
        });
        setAiChangedLinesByFile((prev) => {
            const next: Record<string, number[]> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (!isSamePath(k, filePath)) next[k] = v;
            }
            return next;
        });
        Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
            if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
        });
        if (activeFile && isSamePath(activeFile, filePath)) clearAIDecorations();
        if (rootPath) refreshFileTree();
    };

    // Strictly project-scoped files for editor tabs and active viewer
    const projectOpenFiles = React.useMemo(() => {
        if (!rootPath) return openFiles;
        return openFiles.filter(f => isFileInProject(f.path, rootPath));
    }, [openFiles, rootPath]);

    const effectiveActiveFile = React.useMemo(() => {
        if (!activeFile) return null;
        if (!isFileInProject(activeFile, rootPath)) return null;
        return activeFile;
    }, [activeFile, rootPath]);

    const activeFileObj = React.useMemo(() => {
        if (!effectiveActiveFile) return undefined;
        return openFiles.find((f) => isSamePath(f.path, effectiveActiveFile));
    }, [openFiles, effectiveActiveFile]);

    const activePendingPatch = React.useMemo(() => {
        if (!effectiveActiveFile || activeFileObj?.isDiff || activeFileObj?.isBinary) return undefined;
        return pendingPatches.find((p) => isSamePath(p.filePath, effectiveActiveFile));
    }, [pendingPatches, effectiveActiveFile, activeFileObj]);

    const activeHunks = React.useMemo(() => {
        if (!activePendingPatch) return [];
        const currentText = activeFileObj ? activeFileObj.content : activePendingPatch.patchedContent;
        return computeDiffHunks(activePendingPatch.originalContent || '', currentText || '');
    }, [activePendingPatch, activeFileObj]);

    const handleAcceptHunk = async (filePath: string, hunk: DiffHunk) => {
        const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
        if (!patch) return;
        const curr = openFiles.find((f) => isSamePath(f.path, filePath))?.content ?? patch.patchedContent;
        const nextOriginal = applyHunkAcceptance(patch.originalContent || '', curr, hunk);
        const remaining = computeDiffHunks(nextOriginal, curr);
        if (remaining.length === 0) {
            await handleAcceptSingleFile(filePath);
            return;
        }
        const remLines = computeChangedLinesFromHunks(remaining);
        setPendingPatches((prev) =>
            prev.map((p) =>
                isSamePath(p.filePath, filePath)
                    ? { ...p, originalContent: nextOriginal, patchedContent: curr, changedLineNumbers: remLines }
                    : p
            )
        );
        setAiChangedLinesByFile((prev) => ({ ...prev, [filePath]: remLines }));
    };

    const handleRejectHunk = async (filePath: string, hunk: DiffHunk) => {
        const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
        if (!patch) return;
        const curr = openFiles.find((f) => isSamePath(f.path, filePath))?.content ?? patch.patchedContent;
        const reverted = applyHunkRejection(patch.originalContent || '', curr, hunk);
        const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');
        const remaining = computeDiffHunks(patch.originalContent || '', reverted);

        setOpenFiles((prev) =>
            prev.map((f) => (isSamePath(f.path, filePath) ? { ...f, content: reverted, modified: remaining.length > 0 || isVirtual } : f))
        );
        if (!isVirtual && rootPath && (!askBeforeEditing || remaining.length === 0)) {
            await saveFileToBackend(patch.filePath, reverted);
        }

        if (remaining.length === 0) {
            if (patch.isNewFile && reverted === '') {
                await handleRejectSingleFile(filePath);
                return;
            }
            markTimelineFilesStatus('rejected', filePath);
            setPendingPatches((prev) => prev.filter((p) => !isSamePath(p.filePath, filePath)));
            setChangedFiles((prev) => {
                const next = new Set<string>();
                prev.forEach((p) => {
                    if (!isSamePath(p, filePath)) next.add(p);
                });
                return next;
            });
            setAiChangedLinesByFile((prev) => {
                const next: Record<string, number[]> = {};
                for (const [k, v] of Object.entries(prev)) {
                    if (!isSamePath(k, filePath)) next[k] = v;
                }
                return next;
            });
            Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
            });
            clearAIDecorations();
            return;
        }

        const remLines = computeChangedLinesFromHunks(remaining);
        setPendingPatches((prev) =>
            prev.map((p) =>
                isSamePath(p.filePath, filePath)
                    ? { ...p, patchedContent: reverted, changedLineNumbers: remLines }
                    : p
            )
        );
        setAiChangedLinesByFile((prev) => ({ ...prev, [filePath]: remLines }));
    };

    useEffect(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model || !effectiveActiveFile || !activePendingPatch || activeHunks.length === 0) {
            if (editor && hunkViewZoneIdsRef.current.length > 0) {
                try {
                    editor.changeViewZones((accessor) => {
                        hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                        hunkViewZoneIdsRef.current = [];
                    });
                } catch {}
            }
            hunkZoneNodesRef.current.clear();
            setHunkWidgetPositions([]);
            return;
        }

        const changedLineNums = computeChangedLinesFromHunks(activeHunks);
        const decorations: monaco.editor.IModelDeltaDecoration[] = changedLineNums.map((line) => ({
            range: new monaco.Range(line, 1, line, 1),
            options: {
                isWholeLine: true,
                className: 'ai-line-added',
            },
        }));
        decorationsRef.current = editor.deltaDecorations(decorationsRef.current, decorations);

        const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight) || 24;
        const modelLineCount = model.getLineCount();
        const zoneNodes = new Map<string, HTMLElement>();

        const syncOverlayPositions = () => {
            const ed = editorRef.current;
            const edDom = ed?.getDomNode();
            if (!ed || !edDom) return;
            const edRect = edDom.getBoundingClientRect();
            const layout = ed.getLayoutInfo();
            const next: Array<{ hunk: DiffHunk; top: number; left: number; editorHeight: number }> = [];
            for (const h of activeHunks) {
                const node = zoneNodes.get(h.id);
                if (!node || !node.isConnected) continue;
                const zRect = node.getBoundingClientRect();
                if (zRect.height === 0) continue;
                next.push({
                    hunk: h,
                    top: Math.round(zRect.top - edRect.top),
                    left: layout.contentLeft + 8,
                    editorHeight: layout.height,
                });
            }
            setHunkWidgetPositions(next);
        };
        syncHunkPositionsRef.current = syncOverlayPositions;

        editor.changeViewZones((accessor) => {
            hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
            const newIds: string[] = [];

            for (const h of activeHunks) {
                const dom = document.createElement('div');
                dom.style.width = '100%';
                dom.style.boxSizing = 'border-box';
                dom.style.pointerEvents = 'none';
                dom.style.fontFamily = "'Geist Mono', monospace";
                dom.style.fontSize = `${fontSize}px`;
                dom.style.lineHeight = `${lineHeight}px`;

                const slot = document.createElement('div');
                slot.style.height = '26px';
                dom.appendChild(slot);

                if (h.removedLines.length > 0) {
                    const delBox = document.createElement('div');
                    delBox.style.background = themeMode === 'dark' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(239, 68, 68, 0.09)';
                    delBox.style.borderLeft = '3px solid rgba(239, 68, 68, 0.8)';
                    delBox.style.color = themeMode === 'dark' ? '#fca5a5' : '#991b1b';
                    for (const rawLine of h.removedLines) {
                        const row = document.createElement('div');
                        row.style.height = `${lineHeight}px`;
                        row.style.lineHeight = `${lineHeight}px`;
                        row.style.whiteSpace = 'pre';
                        row.style.overflow = 'hidden';
                        row.style.paddingLeft = '6px';
                        row.style.opacity = '0.88';
                        row.textContent = rawLine;
                        delBox.appendChild(row);
                    }
                    dom.appendChild(delBox);
                }

                const totalHeight = 26 + h.removedLines.length * lineHeight;
                const afterLine = h.type === 'delete'
                    ? Math.max(0, Math.min(modelLineCount, h.newStartLine - 1))
                    : Math.max(0, h.newStartLine - 1);

                zoneNodes.set(h.id, dom);
                const zid = accessor.addZone({
                    afterLineNumber: afterLine,
                    heightInPx: totalHeight,
                    domNode: dom,
                    onDomNodeTop: () => {
                        requestAnimationFrame(syncOverlayPositions);
                    },
                });
                newIds.push(zid);
            }

            hunkViewZoneIdsRef.current = newIds;
        });

        hunkZoneNodesRef.current = zoneNodes;
        const raf = requestAnimationFrame(syncOverlayPositions);
        const timer = setTimeout(syncOverlayPositions, 45);

        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(timer);
            syncHunkPositionsRef.current = () => {};
            const ed = editorRef.current;
            if (ed && hunkViewZoneIdsRef.current.length > 0) {
                try {
                    ed.changeViewZones((accessor) => {
                        hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                        hunkViewZoneIdsRef.current = [];
                    });
                } catch {}
            }
        };
    }, [activeHunks, effectiveActiveFile, activePendingPatch, fontSize, themeMode, editorMountedSeq]);

    const handleOpenAgentFile = useCallback((filePathOrName: string) => {
        if (!filePathOrName) return;
        const targetNorm = filePathOrName.replace(/\\/g, '/').toLowerCase();
        const foundOpen = projectOpenFiles.find(
            (f) => isSamePath(f.path, filePathOrName) || f.name.toLowerCase() === targetNorm.split('/').pop()
        );
        if (foundOpen) {
            setActiveFile(foundOpen.path);
            return;
        }
        if (rootPath) {
            const abs = /^[a-zA-Z]:[\\/]/.test(filePathOrName) || filePathOrName.startsWith('/')
                ? filePathOrName
                : `${rootPath}\\${filePathOrName.replace(/\//g, '\\')}`;
            openFile({ name: abs.split(/[\\/]/).pop() || abs, path: abs, type: 'file' });
        }
    }, [projectOpenFiles, rootPath]);

    const handleReviewAgentChanges = useCallback((filePath?: string) => {
        if (filePath) {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (patch) {
                const diffTabPath = `diff://${patch.filePath}?agent=1`;
                const name = `Diff: ${patch.filePath.split(/[\\/]/).pop()}`;
                setOpenFiles((prev) => {
                    const existing = prev.find((f) => f.path === diffTabPath);
                    if (existing) {
                        return prev.map((f) =>
                            f.path === diffTabPath
                                ? { ...f, diffOriginal: patch.originalContent, diffModified: patch.patchedContent }
                                : f
                        );
                    }
                    return [
                        ...prev,
                        {
                            path: diffTabPath,
                            name,
                            content: patch.unifiedDiff,
                            language: getLanguage(patch.filePath),
                            modified: false,
                            isDiff: true,
                            diffOriginal: patch.originalContent,
                            diffModified: patch.patchedContent,
                        },
                    ];
                });
                setActiveFile(diffTabPath);
                return;
            }
        }
        setDiffPreviewOpen(true);
    }, [pendingPatches]);

    return (
        <div className={`neural-code-view fixed top-[64px] bottom-4 right-4 z-[30] transition-all duration-300 rounded-[22px] border border-[rgba(22,21,40,0.08)] dark:border-white/10 shadow-glass overflow-hidden ${
            isSidebarCollapsed ? 'left-4 md:left-[84px]' : 'left-4 md:left-[296px]'
        } ${themeMode === 'dark' ? 'dark bg-[#181824]' : 'bg-[#FFFFFF]'} text-[#16151f] dark:text-[#E2E8F0] flex flex-col antialiased select-none font-['Geist']`}>
            {/* 1. Custom Title Bar (46px) */}
            <CustomTitleBar
                projectName={projectPages.find(p => p.id === activeProjectPageId)?.name || (rootPath ? rootPath.split(/[\\/]/).pop() : 'Workspace') || 'Workspace'}
                activeFilePath={effectiveActiveFile}
                isAgentRunning={isLoading || editorStage === 'planning' || editorStage === 'generating_patch'}
                hasUnsavedChanges={openFiles.some(f => f.modified)}
                onNewFile={() => handleOpenNewFileDialog()}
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
                {/* Activity Rail */}
                <ActivityRail
                    activeTool={showSidebar ? activeSidebarTab : null}
                    isAgentPanelOpen={showAgent}
                    gitChangeCount={gitChangeCount}
                    extensionUpdateCount={0}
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

                {/* Sidebar (Explorer / Search / Git / Extensions) - Flush edge-to-edge */}
                {showSidebar && (
                    <div
                        style={{ width: `${sidebarWidth}px` }}
                        className="h-full shrink-0 flex relative border-r border-[rgba(22,21,40,0.08)] dark:border-white/[0.08]"
                    >
                        {activeSidebarTab === 'explorer' && (
                            <FileExplorer
                                rootPath={rootPath}
                                rootName={rootPath ? rootPath.split(/[\\/]/).pop() || 'Workspace' : 'Workspace'}
                                files={(() => {
                                    const normKey = (p: string) =>
                                        (p || '')
                                            .replace(/^file:\/\//i, '')
                                            .replace(/^\/([a-zA-Z]:)/, '$1')
                                            .replace(/\\/g, '/')
                                            .replace(/\/+$/, '')
                                            .toLowerCase();

                                    const errorCountByPath: Record<string, number> = {};
                                    const warningCountByPath: Record<string, number> = {};
                                    for (const prob of problems) {
                                        if (!prob?.filePath) continue;
                                        const k = normKey(prob.filePath);
                                        if (prob.severity === 'error') {
                                            errorCountByPath[k] = (errorCountByPath[k] || 0) + 1;
                                        } else if (prob.severity === 'warning') {
                                            warningCountByPath[k] = (warningCountByPath[k] || 0) + 1;
                                        }
                                    }

                                    const statusByPath: Record<string, 'A' | 'M' | 'U'> = { ...gitFileStatuses };
                                    for (const cp of changedFiles) {
                                        const k = normKey(cp);
                                        if (!statusByPath[k]) statusByPath[k] = 'M';
                                    }
                                    for (const p of pendingPatches) {
                                        const k = normKey(p.filePath);
                                        statusByPath[k] = p.isNewFile ? 'A' : 'M';
                                    }

                                    const pickHigherStatus = (
                                        a?: 'A' | 'M' | 'U',
                                        b?: 'A' | 'M' | 'U'
                                    ): 'A' | 'M' | 'U' | undefined => {
                                        if (a === 'M' || b === 'M') return 'M';
                                        if (a === 'A' || b === 'A') return 'A';
                                        if (a === 'U' || b === 'U') return 'U';
                                        return undefined;
                                    };

                                    const mapNode = (n: FileNode): ExplorerFileNode => {
                                        const k = normKey(n.path);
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

                                        // Aggregate across loaded descendants first
                                        for (const child of mappedChildren || []) {
                                            dirErrs += child.errorCount || 0;
                                            dirWarns += child.warningCount || 0;
                                            dirStatus = pickHigherStatus(dirStatus, child.pendingStatus);
                                        }
                                        // Also catch collapsed/unloaded subfolders by path prefix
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
                                })()}
                                activeFilePath={activeFile}
                                onToggleExpand={handleLoadDirectory}
                                onSelectFile={(filePath) => {
                                    const found = openFiles.find(f => isSamePath(f.path, filePath));
                                    if (found) {
                                        setActiveFile(found.path);
                                        return;
                                    }
                                    const staged = pendingPatches.find(p => isSamePath(p.filePath, filePath));
                                    if (staged) {
                                        const fname = staged.filePath.split(/[\\/]/).pop() || staged.filePath;
                                        setOpenFiles(prev => {
                                            const next = [...prev, {
                                                path: staged.filePath,
                                                name: fname,
                                                content: staged.patchedContent,
                                                language: getLanguage(fname),
                                                modified: true,
                                            }];
                                            openFilesRef.current = next;
                                            return next;
                                        });
                                        setActiveFile(staged.filePath);
                                        return;
                                    }
                                    handleOpenFile({ name: filePath.split(/[\\/]/).pop() || '', path: filePath, type: 'file' });
                                }}
                                onCreateFile={() => handleOpenNewFileDialog(rootPath)}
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
                                onBranchChange={handleBranchChange}
                                onOpenGitGraph={() => setShowGitGraph(true)}
                            />
                        )}
                        {activeSidebarTab === 'extensions' && (
                            <div className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] overflow-hidden">
                                <ExtensionsPanel
                                    rootPath={rootPath}
                                    onExtensionStateChanged={refreshExtensions}
                                    onOpenGitGraph={() => setShowGitGraph(true)}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* Resizable Divider Handle between Sidebar and Editor (flush 1px border + hover highlight) */}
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

                {/* Editor Column - Flush merged center pane */}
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
                        {projectOpenFiles.length > 0 ? projectOpenFiles.map((file, idx) => {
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
                                            e.dataTransfer.setData(
                                                'application/x-shilpi-file',
                                                JSON.stringify(item)
                                            );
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
                                            onClick={(e) => { e.stopPropagation(); handleRequestCloseTab(file.path); }}
                                            className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[10px] group-hover:hidden text-[var(--warn)]"
                                        >
                                            ●
                                        </span>
                                    ) : null}
                                    <button
                                        onClick={(e) => { e.stopPropagation(); handleRequestCloseTab(file.path); }}
                                        className={`p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white transition-opacity ${
                                            file.modified ? 'hidden group-hover:block' : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            );
                        }) : (
                            <div className="flex items-center px-3 py-1 text-xs text-[var(--ink-3)] font-mono">
                                No open files
                            </div>
                        )}
                    </div>

                    {/* Breadcrumbs Row + Minimap quick toggle */}
                    {effectiveActiveFile && (
                        <div className="h-6 px-3 bg-white dark:bg-[#11101a] border-b border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--ink-3)] shrink-0">
                            <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
                                <span
                                    onClick={() => { if (rootPath) setActiveSidebarTab('explorer'); }}
                                    className="text-[var(--brand)] dark:text-[var(--brand-hi)] hover:underline cursor-pointer font-medium shrink-0"
                                >
                                    {rootPath ? rootPath.split(/[\\/]/).pop() : 'workspace'}
                                </span>
                                {(() => {
                                    const rel = rootPath && effectiveActiveFile.startsWith(rootPath)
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
                            <PlanPanel
                                plan={pendingPlan}
                                onApprove={handleApprovePlan}
                                onReject={handleRejectPlan}
                                onClose={() => setShowPlanModal(false)}
                                stageLabel={editorStage !== 'idle' ? `${editorStage}${stageMessage ? ` • ${stageMessage}` : ''}` : undefined}
                                isGenerating={editorStage === 'generating_patch' || editorStage === 'validating'}
                            />
                        ) : effectiveActiveFile ? (
                            <>
                                {/* Generation in progress banner */}
                                {(editorStage === 'generating_patch' || editorStage === 'validating') && (
                                    <div className="w-full flex items-center gap-3 px-4 py-1.5 bg-[#5b46e8]/[0.08] border-b border-[#5b46e8]/15 text-[#5b46e8] dark:text-[#9a82ff] text-[11px] font-medium shrink-0 z-10 animate-pulse">
                                        <span>{stageMessage || 'Shilpi is editing...'}</span>
                                    </div>
                                )}

                                {openFiles.find(f => f.path === effectiveActiveFile)?.isBinary ? (
                                    <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center select-none bg-black/[0.01]">
                                        <div className="w-16 h-16 rounded-2xl bg-[var(--brand)]/10 text-[var(--brand)] dark:text-[var(--brand-hi)] flex items-center justify-center mb-4 shadow-sm">
                                            <Code2 size={32} />
                                        </div>
                                        <h3 className="text-sm font-semibold text-[var(--ink)] dark:text-[var(--surface-2)] mb-1 font-mono">
                                            {openFiles.find(f => f.path === effectiveActiveFile)?.name}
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
                                    <GitGraphTab
                                        rootPath={rootPath}
                                        onOpenFile={(filePath) => {
                                            setShowGitGraph(false);
                                            handleOpenSearchMatch(filePath, 1);
                                        }}
                                        onClose={() => setShowGitGraph(false)}
                                    />
                                ) : openFiles.find(f => f.path === effectiveActiveFile)?.isDiff ? (
                                    <DiffEditor
                                        height="100%"
                                        original={openFiles.find(f => f.path === effectiveActiveFile)?.diffOriginal || ''}
                                        modified={openFiles.find(f => f.path === effectiveActiveFile)?.diffModified || ''}
                                        language={getLanguage((openFiles.find(f => f.path === effectiveActiveFile)?.name || '').replace(/^Diff:\s*/i, ''))}
                                        theme={themeMode === 'dark' ? 'neural-dark' : 'neural-light'}
                                        beforeMount={(monacoInstance) => {
                                            registerMonacoThemes(monacoInstance);
                                            monacoInstance.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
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
                                    <div className="relative w-full flex-1 min-h-0">
                                        <Editor
                                            height="100%"
                                            path={effectiveActiveFile}
                                            defaultLanguage={getLanguage(effectiveActiveFile)}
                                            defaultValue={openFiles.find(f => f.path === effectiveActiveFile)?.content || ''}
                                            value={openFiles.find(f => f.path === effectiveActiveFile)?.content || ''}
                                            theme={themeMode === 'dark' ? 'neural-dark' : 'neural-light'}
                                            beforeMount={(monacoInstance) => {
                                                registerMonacoThemes(monacoInstance);
                                                monacoInstance.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
                                            }}
                                            onMount={handleEditorDidMount}
                                            onValidate={() => {
                                                syncMonacoMarkers(monacoApiRef.current || monaco);
                                            }}
                                            onChange={(value) => {
                                                if (value !== undefined) handleEditorChange(value);
                                            }}
                                            options={{
                                                glyphMargin: true,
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
                                                insertMode: 'insert'
                                            },
                                                acceptSuggestionOnEnter: 'smart',
                                                tabCompletion: 'on'
                                            }}
                                        />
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
                                    </div>
                                )}
                            </>
                        ) : (
                            <div className="flex-1 flex flex-col items-center justify-center bg-[var(--surface-2)]/50 dark:bg-[var(--surface)]/50 relative w-full h-full p-6 text-center select-none">
                                <div className="w-16 h-16 rounded-2xl bg-white dark:bg-[var(--surface)] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] shadow-sm flex items-center justify-center text-[var(--brand)] dark:text-[var(--brand-hi)] mb-4">
                                    <Code2 size={28} />
                                </div>
                                <h2 className="text-sm font-semibold text-[var(--ink)] dark:text-[var(--surface-2)] mb-1 font-serif text-lg">No Active File</h2>
                                {detectedProject ? (
                                    <div className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--brand)]/10 text-[var(--brand)] dark:text-[var(--brand-hi)] text-xs font-mono">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                                        <span>{detectedProject.summary} ({detectedProject.fileCount} files)</span>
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

                    {/* Collapsible Terminal Panel with height transition */}
                    <div
                        style={{
                            height: terminalOpen
                                ? (terminalMaximized ? 'calc(100% - 42px)' : `${terminalHeight}px`)
                                : '38px'
                        }}
                        className={`transition-[height] duration-100 ease-out border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] ${terminalOpen ? 'overflow-visible' : 'overflow-hidden'} shrink-0 relative z-20`}
                    >
                        {/* Terminal Resize Handle */}
                        {terminalOpen && !terminalMaximized && (
                            <div
                                onMouseDown={handleMouseDownTerminal}
                                className="group absolute -top-[3px] left-0 right-0 h-[6px] flex items-center justify-center cursor-row-resize z-20 select-none"
                                title="Drag to resize terminal"
                            >
                                <div
                                    className={`h-[2px] w-full transition-colors duration-150 ${
                                        isDraggingTerminal
                                            ? 'bg-[var(--brand)]'
                                            : 'bg-transparent group-hover:bg-[var(--brand)]/75'
                                    }`}
                                />
                            </div>
                        )}
                        <TerminalPanel
                            isOpen={terminalOpen}
                            onToggle={() => {
                                setTerminalOpen(prev => {
                                    if (prev) setTerminalMaximized(false);
                                    return !prev;
                                });
                            }}
                            projectId={activeProjectPageId || projectPages[0]?.id || 'default'}
                            cwd={(projectPages.find(p => p.id === activeProjectPageId)?.path || rootPath) || undefined}
                            fallbackCwd={'D:\\All Projects'}
                            workspaceReady={rootPath !== null && !!activeProjectPageId}
                            isMaximized={terminalMaximized}
                            themeMode={themeMode}
                            onToggleMaximize={() => {
                                setTerminalOpen(true);
                                setTerminalMaximized(prev => !prev);
                            }}
                            hideHeader={false}
                            onOpenFile={(filePath, line, col) => handleOpenSearchMatch(filePath, line || 1, col)}
                            problems={problems}
                            outputLogs={outputLogs}
                            agentLogs={timeline.map(t => ({ id: t.id, role: t.role, content: t.content || '', timestamp: t.timestamp }))}
                        />
                    </div>
                </div>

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
                            selectedModel={selectedLlmModel}
                            availableModels={discoveredModels}
                            modelsLoading={modelsLoading}
                            onRefreshModels={() => {
                                void refreshCodingModels();
                            }}
                            onSelectModel={handleSelectModel}
                            onSendMessage={(text: string, attachments?: SendMessageAttachments) =>
                                handleExecuteAgentPrompt(text, {
                                    images: attachments?.images,
                                    contextFiles: attachments?.files,
                                    modelOverride: attachments?.modelOverride,
                                })
                            }
                            onRedoMessage={handleRedoFromMessage}
                            onStopAgent={() => {
                                if (pendingCommandApproval) {
                                    void handleCommandDecision(pendingCommandApproval.approvalId, 'reject');
                                }
                                activeRunIdRef.current += 1;
                                abortControllerRef.current?.abort();
                                abortControllerRef.current = null;
                                setPendingCommandApproval(null);
                                setIsLoading(false);
                                setEditorStage('idle');
                                setTimeline((prev) =>
                                    prev.map((t) =>
                                        t.isWorking ? { ...t, isWorking: false, currentActivity: undefined, summary: t.summary || 'Stopped by user.' } : t
                                    )
                                );
                            }}
                            onNewChat={handleNewChat}
                            sessions={chatSessions}
                            activeSessionId={activeSessionId}
                            onSelectSession={handleSelectSession}
                            onDeleteSession={handleDeleteSession}
                            onRenameSession={handleRenameSession}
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
                    onToggleTerminal={() => setTerminalOpen(prev => !prev)}
                    isTerminalOpen={terminalOpen}
                    onChangeTabSize={setTabSize}
                    onChangeLanguage={() => setIsLanguageModalOpen(true)}
                    onInitGit={handleInitGit}
                />
            </div>

            {/* Diff Preview Modal */}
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

            {/* Task Runner Modal */}
            <TaskRunnerModal
                open={showTaskRunnerModal}
                tasks={detectedTasks}
                onClose={() => setShowTaskRunnerModal(false)}
                onRunTask={handleRunTask}
            />

            {/* Developer Workspace Diagnostics Modal (Step 0) */}
            <WorkspaceDiagnosticsModal
                open={showDiagnosticsModal}
                onClose={() => setShowDiagnosticsModal(false)}
                currentRoot={rootPath}
            />

            {/* New Project Modal */}
            <NewProjectModal
                isOpen={showNewProjectModal}
                onClose={() => setShowNewProjectModal(false)}
                defaultLocation={rootPath ? (rootPath.includes('\\') ? rootPath.substring(0, rootPath.lastIndexOf('\\')) : rootPath.substring(0, rootPath.lastIndexOf('/'))) : 'D:\\All Projects'}
                onCreateProject={handleConfirmCreateProject}
            />

            {/* New File Modal */}
            <NewFileModal
                isOpen={showNewFileModal}
                currentRootPath={rootPath}
                targetDir={newFileTargetDir}
                onClose={() => setShowNewFileModal(false)}
                onCreateFile={handleConfirmCreateFile}
            />
        </div>
    );
}

const CodeEditorView = React.memo(CodeEditorViewInner);
export default CodeEditorView;
