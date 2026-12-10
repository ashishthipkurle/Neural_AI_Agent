"use client";

import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { getBackendHttpPort } from "../../lib/backendUrl";
import { Terminal as XTerm } from "xterm";
import { FitAddon } from "xterm-addon-fit";
import {
    ChevronUp,
    ChevronDown,
    Plus,
    X,
    Terminal as TerminalIcon,
    Lock,
    Unlock,
    Columns,
    RotateCcw,
    Trash2,
    Check,
    Search,
    AlertCircle,
    AlertTriangle,
    Info,
    Copy,
    Bot,
    ArrowRight,
    Maximize2,
    Minimize2,
    Globe,
    ExternalLink,
    Eraser,
    Bug
} from "lucide-react";
import "xterm/css/xterm.css";
import { api } from "../../lib/api";
import type { AvailableShell } from "../../types/electron";
import type { ThemeMode } from "../../theme/tokens";
import { safeCopyToClipboard } from "../../lib/clipboard";
import { safeSet, safeRemove } from "../../lib/safeStorage";
import {
    createShellIntegrationTracker,
    getShellIntegrationSetupSnippet,
    type TerminalShellState,
} from "./terminalShellIntegration";

interface TerminalTab {
    id: string;
    projectId: string;
    name: string;
    shell: string;
    cwd: string;
    aiWritable: boolean;
}

export interface ProblemItem {
    id: string;
    filePath: string;
    message: string;
    severity: "error" | "warning" | "info";
    startLineNumber: number;
    startColumn: number;
    endLineNumber?: number;
    endColumn?: number;
    source?: string;
}

export interface OutputLogItem {
    id: string;
    channel: "tasks" | "build" | "main" | "system" | "Neural Workspace" | string;
    text: string;
    timestamp: number;
}

export interface DebugConsoleEntry {
    id: string;
    category: "stdout" | "stderr" | "console" | "input" | "result" | "error" | string;
    text: string;
    timestamp: number;
}

interface DetectedPort {
    port: number;
    url: string;
    label: string;
    lastSeen: number;
}

interface SearchMatch {
    row: number;
    col: number;
    length: number;
}

interface TerminalPanelProps {
    isOpen: boolean;
    onToggle: () => void;
    projectId?: string;
    cwd?: string;
    fallbackCwd?: string;
    workspaceReady?: boolean;
    isMaximized?: boolean;
    onToggleMaximize?: () => void;
    themeMode?: ThemeMode;
    hideHeader?: boolean;
    onOpenFile?: (filePath: string, line?: number, col?: number) => void;
    problems?: ProblemItem[];
    outputLogs?: OutputLogItem[];
    agentLogs?: Array<{ id: string; role: string; content: string; timestamp: number }>;
    debugLogs?: DebugConsoleEntry[];
    debugActive?: boolean;
    onDebugEvaluate?: (expression: string) => Promise<void>;
    onClearDebugLogs?: () => void;
    requestedView?: { view: "problems" | "output" | "agent" | "terminal" | "ports" | "debug"; nonce: number } | null;
    onTerminalOutput?: (recentOutput: string) => void;
}

const DEFAULT_CWD = "";

function getShellBadgeName(shell: string): string {
    if (shell === "powershell") return "pwsh";
    if (shell === "git-bash" || shell === "bash") return "bash";
    if (shell === "wsl") return "wsl";
    return shell || "cmd";
}

interface TermInstanceRecord {
    term: XTerm;
    fit: FitAddon;
    containerEl: HTMLDivElement;
    cleanup: () => void;
    resizeNow: () => void;
}

const LIGHT_XTERM_THEME = {
    background: "#ffffff",
    foreground: "#1e1b2e",
    cursor: "#5b46e8",
    cursorAccent: "#ffffff",
    selectionBackground: "rgba(91, 70, 232, 0.18)",
    black: "#1e1b2e",
    red: "#dc2626",
    green: "#15803d",
    yellow: "#b45309",
    blue: "#2563eb",
    magenta: "#7c3aed",
    cyan: "#0e7490",
    white: "#475569",
    brightBlack: "#64748b",
    brightRed: "#ef4444",
    brightGreen: "#16a34a",
    brightYellow: "#d97706",
    brightBlue: "#3b82f6",
    brightMagenta: "#8b5cf6",
    brightCyan: "#0891b2",
    brightWhite: "#1e293b",
};

const DARK_XTERM_THEME = {
    background: "#121319",
    foreground: "#e4e4e7",
    cursor: "#a78bfa",
    cursorAccent: "#121319",
    selectionBackground: "rgba(124, 92, 255, 0.32)",
    black: "#18181b",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#facc15",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#e4e4e7",
    brightBlack: "#71717a",
    brightRed: "#fca5a5",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#ffffff",
};

export default function TerminalPanel({
    isOpen,
    onToggle,
    projectId = "default",
    cwd,
    fallbackCwd = "",
    workspaceReady = true,
    isMaximized = false,
    onToggleMaximize,
    themeMode = "light",
    hideHeader = false,
    onOpenFile,
    problems = [],
    outputLogs = [],
    agentLogs = [],
    debugLogs = [],
    debugActive = false,
    onDebugEvaluate,
    onClearDebugLogs,
    requestedView = null,
    onTerminalOutput,
}: TerminalPanelProps) {
    const isDark = themeMode === "dark";
    const projectKey = (projectId || "default").trim() || "default";

    const [activeView, setActiveView] = useState<"problems" | "output" | "agent" | "terminal" | "ports" | "debug">("terminal");
    const [debugReplInput, setDebugReplInput] = useState("");
    const [debugReplHistory, setDebugReplHistory] = useState<string[]>([]);
    const [debugHistIdx, setDebugHistIdx] = useState<number>(-1);
    const debugScrollRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (requestedView?.view) {
            setActiveView(requestedView.view);
        }
    }, [requestedView]);

    useEffect(() => {
        if (activeView === "debug" && debugScrollRef.current) {
            debugScrollRef.current.scrollTop = debugScrollRef.current.scrollHeight;
        }
    }, [debugLogs, activeView]);
    const [selectedOutputChannel, setSelectedOutputChannel] = useState<
        "tasks" | "build" | "main" | "system" | "Neural Workspace"
    >("tasks");

    // Per-project isolated tabs, active tab, split tab & ports
    const [allTabs, setAllTabs] = useState<TerminalTab[]>([]);
    const [activeTabByProject, setActiveTabByProject] = useState<Record<string, string>>({});
    const [splitTabByProject, setSplitTabByProject] = useState<Record<string, string | null>>({});
    const [portsByProject, setPortsByProject] = useState<Record<string, DetectedPort[]>>({});

    const [availableShells, setAvailableShells] = useState<AvailableShell[]>([
        { id: "powershell", name: "PowerShell", path: "powershell.exe" },
        { id: "cmd", name: "Command Prompt", path: "cmd.exe" },
    ]);
    const [showShellDropdown, setShowShellDropdown] = useState(false);

    // Tab inline renaming
    const [editingTabId, setEditingTabId] = useState<string | null>(null);
    const [editingTabName, setEditingTabName] = useState("");

    // Terminal search
    const [showSearch, setShowSearch] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [caseSensitive, setCaseSensitive] = useState(false);
    const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
    const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);

    // References
    const shellDropdownRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const termInstances = useRef<Map<string, TermInstanceRecord>>(new Map());
    const earlyDataBuffersRef = useRef<Map<string, string[]>>(new Map());
    const ptyCleanupsRef = useRef<Map<string, () => void>>(new Map());
    const shellTrackersRef = useRef<Map<string, ReturnType<typeof createShellIntegrationTracker>>>(new Map());
    const [shellStatesByTab, setShellStatesByTab] = useState<Record<string, TerminalShellState>>({});
    const [showShellHistory, setShowShellHistory] = useState(false);
    const pendingAgentTermWritesByProjRef = useRef<Map<string, string[]>>(new Map());
    const pendingAgentTermWritesByTabIdRef = useRef<Map<string, string[]>>(new Map());
    const pendingPtyExecCommandsByProjRef = useRef<Map<string, string[]>>(new Map());
    const pendingPtyExecCommandsByTabIdRef = useRef<Map<string, string[]>>(new Map());
    const aiPtyBusyTabsRef = useRef<Set<string>>(new Set());
    const allTabsRef = useRef<TerminalTab[]>(allTabs);
    allTabsRef.current = allTabs;
    const activeTabByProjectRef = useRef<Record<string, string>>(activeTabByProject);
    activeTabByProjectRef.current = activeTabByProject;
    const sendCommandToPtyTabRef = useRef<(tabId: string, command: string, delayMs?: number) => void>(() => {});
    const onOpenFileRef = useRef(onOpenFile);
    onOpenFileRef.current = onOpenFile;
    const onTerminalOutputRef = useRef(onTerminalOutput);
    onTerminalOutputRef.current = onTerminalOutput;
    const recentTermBufferRef = useRef("");
    const termNotifyTimerRef = useRef<number | null>(null);
    const appendRecentTerminalText = useCallback((rawChunk: string) => {
        if (!rawChunk) return;
        const stripped = rawChunk
            .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
            .replace(/\x1b\][^\x07]*\x07/g, "")
            .replace(/\r/g, "");
        if (!stripped) return;
        const combined = (recentTermBufferRef.current + stripped).slice(-4000);
        recentTermBufferRef.current = combined;
        if (termNotifyTimerRef.current !== null) {
            window.clearTimeout(termNotifyTimerRef.current);
        }
        termNotifyTimerRef.current = window.setTimeout(() => {
            termNotifyTimerRef.current = null;
            onTerminalOutputRef.current?.(recentTermBufferRef.current.trim());
        }, 200);
    }, []);
    const themeRef = useRef(isDark);
    themeRef.current = isDark;
    const activeProjectKeyRef = useRef(projectKey);
    activeProjectKeyRef.current = projectKey;

    const initializedProjectsRef = useRef<Set<string>>(new Set());
    const userEmptiedProjectsRef = useRef<Set<string>>(new Set());

    const effectiveProjectCwd = useMemo(() => {
        const direct = (cwd || "").trim();
        if (direct) return direct;
        return (fallbackCwd || "").trim() || DEFAULT_CWD;
    }, [cwd, fallbackCwd]);

    const projectTabs = useMemo(
        () => allTabs.filter((t) => t.projectId === projectKey),
        [allTabs, projectKey]
    );

    const activeTabId = useMemo(() => {
        const cur = activeTabByProject[projectKey];
        if (cur && projectTabs.some((t) => t.id === cur)) return cur;
        return projectTabs[0]?.id ?? null;
    }, [activeTabByProject, projectKey, projectTabs]);

    const splitTabId = useMemo(() => {
        const sp = splitTabByProject[projectKey];
        if (sp && sp !== activeTabId && projectTabs.some((t) => t.id === sp)) return sp;
        return null;
    }, [splitTabByProject, projectKey, projectTabs, activeTabId]);

    const detectedPorts = useMemo(
        () => portsByProject[projectKey] || [],
        [portsByProject, projectKey]
    );

    /* ========================= UPDATE XTERM THEME LIVE ========================= */
    useEffect(() => {
        const palette = isDark ? DARK_XTERM_THEME : LIGHT_XTERM_THEME;
        termInstances.current.forEach((rec) => {
            rec.term.options.theme = palette;
        });
    }, [isDark]);

    /* ========================= OUTSIDE CLICK FOR DROPDOWN ========================= */
    useEffect(() => {
        if (!showShellDropdown) return;
        const onDocDown = (e: MouseEvent) => {
            if (shellDropdownRef.current && !shellDropdownRef.current.contains(e.target as Node)) {
                setShowShellDropdown(false);
            }
        };
        document.addEventListener("mousedown", onDocDown);
        return () => document.removeEventListener("mousedown", onDocDown);
    }, [showShellDropdown]);

    /* ========================= FETCH AVAILABLE SHELLS ========================= */
    useEffect(() => {
        if (api?.terminal?.getAvailableShells) {
            api.terminal
                .getAvailableShells()
                .then((shells) => {
                    if (shells && shells.length > 0) {
                        setAvailableShells(shells);
                    }
                })
                .catch(() => {});
        }
    }, []);

    /* ========================= PORT DETECTION FROM OUTPUT ========================= */
    const scanTextForPorts = useCallback((targetProjId: string, text: string) => {
        if (!text) return;
        const hits = new Set<number>();
        const rxList = [
            /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/gi,
            /\b(?:listening|running|started|serving)\s+(?:on\s+)?(?:port\s+|https?:\/\/[^\s:]+:)(\d{2,5})/gi,
        ];
        for (const rx of rxList) {
            let m: RegExpExecArray | null;
            while ((m = rx.exec(text)) !== null) {
                const port = Number(m[1]);
                if (Number.isInteger(port) && port >= 80 && port <= 65535) {
                    hits.add(port);
                }
            }
        }
        if (hits.size === 0) return;
        const now = Date.now();
        setPortsByProject((prev) => {
            const next = [...(prev[targetProjId] || [])];
            hits.forEach((port) => {
                const idx = next.findIndex((p) => p.port === port);
                const entry: DetectedPort = {
                    port,
                    url: `http://localhost:${port}`,
                    label: port === 5173 ? "Vite UI" : port === getBackendHttpPort() ? "Python API" : "Local Server",
                    lastSeen: now,
                };
                if (idx >= 0) next[idx] = entry;
                else next.push(entry);
            });
            return { ...prev, [targetProjId]: next.sort((a, b) => a.port - b.port) };
        });
    }, []);

    /* ==================== RACE-FREE EARLY PTY DATA CAPTURE ==================== */
    const ensurePtySubscription = useCallback(
        (tabId: string, tabProjectId: string) => {
            if (ptyCleanupsRef.current.has(tabId) || !api?.terminal) return;
            if (!shellTrackersRef.current.has(tabId)) {
                const matchedTab = allTabsRef.current.find((t) => t.id === tabId);
                shellTrackersRef.current.set(
                    tabId,
                    createShellIntegrationTracker(matchedTab?.cwd || effectiveProjectCwd)
                );
            }
            const cleanupData = api.terminal.onData(tabId, (data: string) => {
                scanTextForPorts(tabProjectId, data);
                appendRecentTerminalText(data);
                const tracker = shellTrackersRef.current.get(tabId);
                if (tracker) {
                    const prevState = tracker.getState();
                    const nextState = tracker.feed(data);
                    if (
                        nextState.integrated !== prevState.integrated ||
                        nextState.phase !== prevState.phase ||
                        nextState.currentCwd !== prevState.currentCwd ||
                        nextState.lastExitCode !== prevState.lastExitCode ||
                        nextState.lastCommand !== prevState.lastCommand ||
                        nextState.history.length !== prevState.history.length
                    ) {
                        setShellStatesByTab((prev) => ({ ...prev, [tabId]: nextState }));
                    }
                }
                const rec = termInstances.current.get(tabId);
                if (rec) {
                    rec.term.write(data);
                } else {
                    const arr = earlyDataBuffersRef.current.get(tabId) || [];
                    if (arr.length < 300) arr.push(data);
                    earlyDataBuffersRef.current.set(tabId, arr);
                }
            });
            const cleanupExit = api.terminal.onExit(tabId, (code: number) => {
                const msg = `\r\n\x1b[31m[Process exited with code ${code}]\x1b[0m\r\n`;
                const rec = termInstances.current.get(tabId);
                if (rec) {
                    rec.term.write(msg);
                } else {
                    const arr = earlyDataBuffersRef.current.get(tabId) || [];
                    arr.push(msg);
                    earlyDataBuffersRef.current.set(tabId, arr);
                }
            });
            ptyCleanupsRef.current.set(tabId, () => {
                cleanupData();
                cleanupExit();
            });
        },
        [scanTextForPorts]
    );

    /* ========================= CREATE PERSONAL PROJECT TAB ========================= */
    const createTab = useCallback(
        (shellType = "powershell", customName?: string, targetProj = projectKey, explicitCwd = effectiveProjectCwd) => {
            const id = crypto.randomUUID();
            const name = customName || getShellBadgeName(shellType);

            userEmptiedProjectsRef.current.delete(targetProj);
            const newTab: TerminalTab = {
                id,
                projectId: targetProj,
                name,
                shell: shellType,
                cwd: explicitCwd,
                aiWritable: true,
            };

            ensurePtySubscription(id, targetProj);
            allTabsRef.current = [...allTabsRef.current, newTab];
            activeTabByProjectRef.current = { ...activeTabByProjectRef.current, [targetProj]: id };
            setAllTabs((prev) => (prev.some((t) => t.id === id) ? prev : [...prev, newTab]));
            setActiveTabByProject((prev) => ({ ...prev, [targetProj]: id }));
            setShowShellDropdown(false);
            setActiveView("terminal");

            api.terminal.create({
                id,
                cwd: explicitCwd,
                shell: shellType,
            });

            return id;
        },
        [projectKey, effectiveProjectCwd, ensurePtySubscription]
    );

    /* ==================== INIT / RESTORE TERMINALS PER PROJECT ==================== */
    useEffect(() => {
        if (!workspaceReady || !api?.terminal) return;

        if (!initializedProjectsRef.current.has(projectKey)) {
            initializedProjectsRef.current.add(projectKey);
            try {
                const saved = localStorage.getItem(`terminal-tabs-${projectKey}`);
                if (saved) {
                    const parsed: TerminalTab[] = JSON.parse(saved);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        const restored: TerminalTab[] = parsed.map((t) => ({
                            ...t,
                            id: t.id || crypto.randomUUID(),
                            projectId: projectKey,
                            name: t.name === "PowerShell" ? "pwsh" : t.name,
                            cwd: t.cwd || effectiveProjectCwd,
                        }));
                        restored.forEach((tab) => ensurePtySubscription(tab.id, projectKey));
                        setAllTabs((prev) => [...prev, ...restored]);
                        setActiveTabByProject((prev) => ({ ...prev, [projectKey]: restored[0].id }));
                        restored.forEach((tab) => {
                            api.terminal.create({
                                id: tab.id,
                                cwd: tab.cwd,
                                shell: tab.shell,
                            });
                        });
                        return;
                    }
                }
            } catch {}
        }

        if (isOpen && projectTabs.length === 0 && !userEmptiedProjectsRef.current.has(projectKey)) {
            createTab("powershell", undefined, projectKey, effectiveProjectCwd);
        }
    }, [workspaceReady, projectKey, effectiveProjectCwd, isOpen, projectTabs.length, ensurePtySubscription, createTab]);

    // Persist tabs cleanly per project
    useEffect(() => {
        if (!initializedProjectsRef.current.has(projectKey)) return;
        try {
            const scoped = projectTabs.map(({ id, projectId: pid, name, shell, cwd: tCwd, aiWritable }) => ({
                id,
                projectId: pid,
                name,
                shell,
                cwd: tCwd,
                aiWritable,
            }));
            safeSet(`terminal-tabs-${projectKey}`, JSON.stringify(scoped));
        } catch {}
    }, [projectKey, projectTabs]);

    /* ========================= CLOSE / KILL TAB OR PROJECT ========================= */
    const disposeTabInternals = useCallback((tabId: string) => {
        api.terminal.kill(tabId).catch(() => {});

        const ptyCleanup = ptyCleanupsRef.current.get(tabId);
        if (ptyCleanup) {
            ptyCleanup();
            ptyCleanupsRef.current.delete(tabId);
        }
        earlyDataBuffersRef.current.delete(tabId);
        pendingAgentTermWritesByTabIdRef.current.delete(tabId);
        pendingPtyExecCommandsByTabIdRef.current.delete(tabId);
        aiPtyBusyTabsRef.current.delete(tabId);
        shellTrackersRef.current.delete(tabId);
        setShellStatesByTab((prev) => {
            if (!(tabId in prev)) return prev;
            const copy = { ...prev };
            delete copy[tabId];
            return copy;
        });

        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.cleanup();
            instance.term.dispose();
            termInstances.current.delete(tabId);
        }
    }, []);

    const closeTab = useCallback(
        (tabId: string) => {
            const closing = allTabsRef.current.find((t) => t.id === tabId);
            const proj = closing?.projectId || projectKey;
            disposeTabInternals(tabId);

            if (splitTabByProject[proj] === tabId) {
                setSplitTabByProject((prev) => ({ ...prev, [proj]: null }));
            }

            setAllTabs((prev) => {
                const next = prev.filter((t) => t.id !== tabId);
                const remainingInProj = next.filter((t) => t.projectId === proj);
                if (remainingInProj.length === 0) {
                    userEmptiedProjectsRef.current.add(proj);
                }
                if (activeTabByProject[proj] === tabId) {
                    setActiveTabByProject((a) => ({
                        ...a,
                        [proj]: remainingInProj.length > 0 ? remainingInProj[remainingInProj.length - 1].id : "",
                    }));
                }
                return next;
            });
        },
        [projectKey, activeTabByProject, splitTabByProject, disposeTabInternals]
    );

    // Clean up all terminals belonging to a closed project page
    useEffect(() => {
        const onProjectClosed = (ev: Event) => {
            const closedProjId = (ev as CustomEvent)?.detail?.projectId;
            if (!closedProjId) return;
            const doomed = allTabsRef.current.filter((t) => t.projectId === closedProjId);
            doomed.forEach((t) => disposeTabInternals(t.id));
            setAllTabs((prev) => prev.filter((t) => t.projectId !== closedProjId));
            safeRemove(`terminal-tabs-${closedProjId}`);
            initializedProjectsRef.current.delete(closedProjId);
            userEmptiedProjectsRef.current.delete(closedProjId);
            pendingAgentTermWritesByProjRef.current.delete(closedProjId);
            pendingPtyExecCommandsByProjRef.current.delete(closedProjId);
        };
        window.addEventListener("shilpi:terminal-close-project", onProjectClosed);
        return () => window.removeEventListener("shilpi:terminal-close-project", onProjectClosed);
    }, [disposeTabInternals]);

    /* ======================= CLEAR & RESTART ====================== */
    const handleClearTerminal = useCallback((tabId: string | null) => {
        if (!tabId) return;
        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.term.clear();
            instance.term.focus();
        }
    }, []);

    const handleRestartTerminal = useCallback(
        (tabId: string | null) => {
            if (!tabId) return;
            const tab = allTabsRef.current.find((t) => t.id === tabId);
            if (!tab) return;

            const instance = termInstances.current.get(tabId);
            if (instance) {
                instance.term.write("\r\n\x1b[33m--- Restarting Terminal Session ---\x1b[0m\r\n");
            }

            const restartCwd = tab.cwd || effectiveProjectCwd;
            api.terminal.kill(tabId).catch(() => {});
            setTimeout(() => {
                ensurePtySubscription(tabId, tab.projectId);
                api.terminal.create({
                    id: tabId,
                    cwd: restartCwd,
                    shell: tab.shell,
                });
                instance?.term.focus();
            }, 120);
        },
        [effectiveProjectCwd, ensurePtySubscription]
    );

    /* ====================== TOGGLE SPLIT PANE ===================== */
    const handleToggleSplit = useCallback(() => {
        if (splitTabId) {
            setSplitTabByProject((prev) => ({ ...prev, [projectKey]: null }));
            return;
        }
        const other = projectTabs.find((t) => t.id !== activeTabId);
        if (other) {
            setSplitTabByProject((prev) => ({ ...prev, [projectKey]: other.id }));
        } else {
            const newId = createTab("powershell");
            setSplitTabByProject((prev) => ({ ...prev, [projectKey]: newId }));
        }
    }, [splitTabId, projectKey, projectTabs, activeTabId, createTab]);

    const toggleAiPermission = useCallback((tabId: string) => {
        setAllTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, aiWritable: !t.aiWritable } : t)));
    }, []);

    const handleStartRename = (tabId: string, currentName: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setEditingTabId(tabId);
        setEditingTabName(currentName);
    };

    const handleCommitRename = (tabId: string) => {
        if (editingTabName.trim()) {
            setAllTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, name: editingTabName.trim() } : t)));
        }
        setEditingTabId(null);
    };

    /* ================= WORKING TERMINAL BUFFER SEARCH ================= */
    const runTerminalSearch = useCallback(
        (query: string, jumpToIdx?: number) => {
            const targetId = activeTabId;
            const rec = targetId ? termInstances.current.get(targetId) : undefined;
            if (!rec || !query) {
                setSearchMatches([]);
                setActiveMatchIdx(0);
                rec?.term.clearSelection();
                return;
            }
            const buf = rec.term.buffer.active;
            const needle = caseSensitive ? query : query.toLowerCase();
            const matches: SearchMatch[] = [];
            for (let row = 0; row < buf.length; row++) {
                const lineObj = buf.getLine(row);
                if (!lineObj) continue;
                const rawLine = lineObj.translateToString(true);
                const haystack = caseSensitive ? rawLine : rawLine.toLowerCase();
                let fromIdx = 0;
                while (fromIdx < haystack.length) {
                    const hit = haystack.indexOf(needle, fromIdx);
                    if (hit === -1) break;
                    matches.push({ row, col: hit, length: query.length });
                    fromIdx = hit + Math.max(1, query.length);
                }
            }
            setSearchMatches(matches);
            if (matches.length === 0) {
                setActiveMatchIdx(0);
                rec.term.clearSelection();
                return;
            }
            const idx =
                typeof jumpToIdx === "number"
                    ? ((jumpToIdx % matches.length) + matches.length) % matches.length
                    : matches.length - 1;
            setActiveMatchIdx(idx);
            const target = matches[idx];
            rec.term.select(target.col, target.row, target.length);
            rec.term.scrollToLine(Math.max(0, target.row - 2));
        },
        [activeTabId, caseSensitive]
    );

    useEffect(() => {
        if (showSearch) {
            runTerminalSearch(searchQuery);
        }
    }, [searchQuery, caseSensitive, showSearch, runTerminalSearch]);

    /* ================= MOUNT XTERM ONCE PER TAB CONTAINER ================= */
    const ensureXTermMounted = useCallback(
        (tab: TerminalTab, containerEl: HTMLDivElement) => {
            ensurePtySubscription(tab.id, tab.projectId);

            if (termInstances.current.has(tab.id)) {
                return;
            }

            containerEl.innerHTML = "";

            const term = new XTerm({
                fontFamily: "Geist Mono, Cascadia Code, JetBrains Mono, Consolas, monospace",
                fontSize: 12.5,
                lineHeight: 1.35,
                scrollback: 6000,
                cursorBlink: true,
                cursorStyle: "bar",
                rightClickSelectsWord: false,
                theme: themeRef.current ? DARK_XTERM_THEME : LIGHT_XTERM_THEME,
            });

            const fit = new FitAddon();
            term.loadAddon(fit);

            term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
                if (ev.type !== "keydown") return true;
                const isMod = ev.ctrlKey || ev.metaKey;
                if (isMod && ev.key.toLowerCase() === "c" && term.hasSelection()) {
                    void safeCopyToClipboard(term.getSelection());
                    term.clearSelection();
                    return false;
                }
                if (isMod && ev.key.toLowerCase() === "v") {
                    navigator.clipboard
                        ?.readText()
                        .then((txt) => {
                            if (txt) term.paste(txt);
                        })
                        .catch(() => {});
                    return false;
                }
                if (isMod && ev.key.toLowerCase() === "f") {
                    setShowSearch(true);
                    setTimeout(() => searchInputRef.current?.focus(), 40);
                    return false;
                }
                return true;
            });

            term.registerLinkProvider({
                provideLinks(bufferLineNumber, callback) {
                    const line = term.buffer.active.getLine(bufferLineNumber - 1);
                    if (!line) return callback(undefined);
                    const lineText = line.translateToString(true);
                    const links: any[] = [];

                    const urlRegex = /https?:\/\/[^\s"'<>\(\)]+/g;
                    let match: RegExpExecArray | null;
                    while ((match = urlRegex.exec(lineText)) !== null) {
                        const url = match[0];
                        const startIndex = match.index + 1;
                        links.push({
                            range: {
                                start: { x: startIndex, y: bufferLineNumber },
                                end: { x: startIndex + url.length - 1, y: bufferLineNumber },
                            },
                            text: url,
                            activate: () => {
                                if (window.electronAPI?.system?.openUrl) {
                                    window.electronAPI.system.openUrl(url);
                                } else {
                                    window.open(url, "_blank");
                                }
                            },
                        });
                    }

                    const fileRegex =
                        /(?:^|[\s"'\(])(([a-zA-Z]:[\\/][^\s:"'\)]+|\.{1,2}[\\/][^\s:"'\)]+|[a-zA-Z0-9_\-\./\\]+\.[a-zA-Z0-9_]+)(?::(\d+))?(?::(\d+))?)/g;
                    while ((match = fileRegex.exec(lineText)) !== null) {
                        const fullMatch = match[1];
                        const rawPath = match[2];
                        const lineNum = match[3] ? parseInt(match[3], 10) : 1;
                        const colNum = match[4] ? parseInt(match[4], 10) : 1;

                        if (rawPath.startsWith("http:") || rawPath.startsWith("https:")) continue;

                        const matchStartInLine = match.index + (match[0].length - fullMatch.length) + 1;
                        links.push({
                            range: {
                                start: { x: matchStartInLine, y: bufferLineNumber },
                                end: { x: matchStartInLine + fullMatch.length - 1, y: bufferLineNumber },
                            },
                            text: fullMatch,
                            activate: () => {
                                onOpenFileRef.current?.(rawPath, lineNum, colNum);
                            },
                        });
                    }

                    callback(links);
                },
            });

            term.open(containerEl);

            const dataDisp = term.onData((data) => {
                api.terminal.input({ id: tab.id, data });
            });

            const resizeNow = () => {
                try {
                    if (!containerEl.offsetWidth || !containerEl.offsetHeight) return;
                    fit.fit();
                    if (api.terminal && term.cols > 1 && term.rows > 0) {
                        api.terminal.resize({
                            id: tab.id,
                            cols: term.cols,
                            rows: term.rows,
                        });
                    }
                } catch {}
            };

            window.addEventListener("resize", resizeNow);
            requestAnimationFrame(resizeNow);
            const tFit = window.setTimeout(resizeNow, 240);

            const observer = new ResizeObserver(() => {
                resizeNow();
            });
            observer.observe(containerEl);

            const cleanup = () => {
                window.clearTimeout(tFit);
                window.removeEventListener("resize", resizeNow);
                observer.disconnect();
                dataDisp.dispose();
            };

            termInstances.current.set(tab.id, { term, fit, containerEl, cleanup, resizeNow });

            const earlyBuffered = earlyDataBuffersRef.current.get(tab.id);
            if (earlyBuffered && earlyBuffered.length > 0) {
                earlyDataBuffersRef.current.delete(tab.id);
                earlyBuffered.forEach((chunk) => term.write(chunk));
            }

            const pendingTabWrites = pendingAgentTermWritesByTabIdRef.current.get(tab.id);
            if (pendingTabWrites && pendingTabWrites.length > 0) {
                pendingAgentTermWritesByTabIdRef.current.delete(tab.id);
                pendingTabWrites.forEach((chunk) => term.write(chunk));
            }

            const pendingAgent = pendingAgentTermWritesByProjRef.current.get(tab.projectId);
            if (pendingAgent && pendingAgent.length > 0) {
                pendingAgentTermWritesByProjRef.current.delete(tab.projectId);
                pendingAgent.forEach((chunk) => term.write(chunk));
            }

            const pendingTabPtyCmds = pendingPtyExecCommandsByTabIdRef.current.get(tab.id);
            if (pendingTabPtyCmds && pendingTabPtyCmds.length > 0 && tab.aiWritable) {
                pendingPtyExecCommandsByTabIdRef.current.delete(tab.id);
                pendingTabPtyCmds.forEach((queuedCmd, idx) => {
                    sendCommandToPtyTabRef.current(tab.id, queuedCmd, 380 + idx * 200);
                });
            }

            term.focus();
        },
        [ensurePtySubscription]
    );

    /* ================ REFIT & FOCUS WHENEVER VISIBLE TERMINAL CHANGES ================ */
    useEffect(() => {
        if (!isOpen || activeView !== "terminal") return;
        const syncFit = (id: string | null) => {
            if (!id) return;
            const rec = termInstances.current.get(id);
            if (!rec) return;
            rec.resizeNow();
            setTimeout(() => rec.resizeNow(), 180);
        };
        syncFit(activeTabId);
        syncFit(splitTabId);
        if (activeTabId) {
            termInstances.current.get(activeTabId)?.term.focus();
        }
    }, [isOpen, activeView, projectKey, activeTabId, splitTabId, isMaximized]);

    /* ================ SHILPI AGENT COMMAND OUTPUT & PTY EXECUTION BRIDGE ================ */
    const sendCommandToPtyTab = useCallback(
        (tabId: string, command: string, delayMs = 0) => {
            const cleanCmd = String(command || "").trim();
            if (!cleanCmd || !api?.terminal) return;
            const tab = allTabsRef.current.find((t) => t.id === tabId);
            if (tab && !tab.aiWritable) return;
            aiPtyBusyTabsRef.current.add(tabId);
            const runWrite = () => {
                api.terminal.input({ id: tabId, data: `${cleanCmd}\r` });
            };
            if (delayMs > 0) {
                window.setTimeout(runWrite, delayMs);
            } else {
                runWrite();
            }
        },
        []
    );
    sendCommandToPtyTabRef.current = sendCommandToPtyTab;

    useEffect(() => {
        if (!isOpen || !activeTabId) return;
        const queued = pendingPtyExecCommandsByProjRef.current.get(projectKey);
        if (!queued || queued.length === 0) return;
        const tab = projectTabs.find((t) => t.id === activeTabId);
        if (!tab || !tab.aiWritable) return;
        const toRun = [...queued];
        pendingPtyExecCommandsByProjRef.current.delete(projectKey);
        toRun.forEach((cmd, idx) => {
            sendCommandToPtyTab(activeTabId, cmd, 380 + idx * 200);
        });
    }, [isOpen, activeTabId, projectKey, projectTabs, sendCommandToPtyTab]);

    useEffect(() => {
        const onAgentRun = (ev: Event) => {
            const detail = (ev as CustomEvent)?.detail;
            if (!detail || !detail.command) return;
            const proj = activeProjectKeyRef.current;
            setActiveView("terminal");

            const curProjTabs = allTabsRef.current.filter((t) => t.projectId === proj);
            const activeForProj = activeTabByProjectRef.current[proj];
            const rawActiveId = activeForProj && curProjTabs.some((t) => t.id === activeForProj)
                ? activeForProj
                : curProjTabs[0]?.id;
            const requestedTabName = String(detail.tab_name ?? detail.tabName ?? "").trim();
            const forceNewTab = Boolean(detail.create_new_tab || detail.createNewTab);
            const explicitCwd = detail.cwd || effectiveProjectCwd;

            const pickOrCreateAgentTab = (isPtyExec: boolean): { tabId: string | undefined; created: boolean } => {
                if (requestedTabName) {
                    const normalizedReq = requestedTabName.toLowerCase();
                    const matching = curProjTabs.find(
                        (t) => t.name.trim().toLowerCase() === normalizedReq && t.aiWritable
                    );
                    if (matching) {
                        const matchingBusy =
                            aiPtyBusyTabsRef.current.has(matching.id) ||
                            shellStatesByTab[matching.id]?.phase === "executing";
                        if (forceNewTab && matchingBusy && normalizedReq !== "server") {
                            let suffix = 2;
                            while (
                                curProjTabs.some(
                                    (t) => t.name.trim().toLowerCase() === `${normalizedReq}-${suffix}`
                                )
                            ) {
                                suffix += 1;
                            }
                            const newId = createTab("powershell", `${requestedTabName}-${suffix}`, proj, explicitCwd);
                            return { tabId: newId, created: true };
                        }
                        if (activeTabByProjectRef.current[proj] !== matching.id) {
                            activeTabByProjectRef.current = { ...activeTabByProjectRef.current, [proj]: matching.id };
                            setActiveTabByProject((prev) => ({ ...prev, [proj]: matching.id }));
                        }
                        return { tabId: matching.id, created: false };
                    }
                    const newId = createTab("powershell", requestedTabName, proj, explicitCwd);
                    return { tabId: newId, created: true };
                }

                if (forceNewTab) {
                    const baseName = isPtyExec ? "server" : "agent";
                    let label = baseName;
                    if (curProjTabs.some((t) => t.name.trim().toLowerCase() === label)) {
                        let suffix = 2;
                        while (curProjTabs.some((t) => t.name.trim().toLowerCase() === `${baseName}-${suffix}`)) {
                            suffix += 1;
                        }
                        label = `${baseName}-${suffix}`;
                    }
                    const newId = createTab("powershell", label, proj, explicitCwd);
                    return { tabId: newId, created: true };
                }

                if (!rawActiveId) {
                    const newId = createTab(
                        "powershell",
                        isPtyExec ? "server" : undefined,
                        proj,
                        explicitCwd
                    );
                    return { tabId: newId, created: true };
                }

                const targetTab = curProjTabs.find((t) => t.id === rawActiveId);
                if (targetTab && !targetTab.aiWritable) {
                    return { tabId: undefined, created: false };
                }

                if (
                    !isPtyExec &&
                    rawActiveId &&
                    (aiPtyBusyTabsRef.current.has(rawActiveId) ||
                        shellStatesByTab[rawActiveId]?.phase === "executing")
                ) {
                    const reusableIdle = curProjTabs.find(
                        (t) =>
                            t.id !== rawActiveId &&
                            t.aiWritable &&
                            !aiPtyBusyTabsRef.current.has(t.id) &&
                            shellStatesByTab[t.id]?.phase !== "executing"
                    );
                    if (reusableIdle) {
                        return { tabId: reusableIdle.id, created: false };
                    }
                    const newId = createTab("powershell", "agent", proj, explicitCwd);
                    return { tabId: newId, created: true };
                }

                return { tabId: rawActiveId, created: false };
            };

            if (detail.execute_in_pty || detail.executeInPty) {
                const cmd = String(detail.command).trim();
                if (!cmd) return;
                const { tabId: targetId, created } = pickOrCreateAgentTab(true);
                if (!targetId) return;

                if (!termInstances.current.has(targetId)) {
                    const arr = pendingPtyExecCommandsByTabIdRef.current.get(targetId) || [];
                    arr.push(cmd);
                    pendingPtyExecCommandsByTabIdRef.current.set(targetId, arr);
                    return;
                }

                const shState = shellStatesByTab[targetId];
                if (aiPtyBusyTabsRef.current.has(targetId)) {
                    // Gracefully interrupt previous AI-started foreground process before restarting cleanly
                    api.terminal.input({ id: targetId, data: "\x03" });
                    sendCommandToPtyTab(targetId, cmd, 320);
                } else if (!created && shState?.phase === "executing") {
                    const runTabId = createTab("powershell", "run", proj, explicitCwd);
                    if (!termInstances.current.has(runTabId)) {
                        const arr = pendingPtyExecCommandsByTabIdRef.current.get(runTabId) || [];
                        arr.push(cmd);
                        pendingPtyExecCommandsByTabIdRef.current.set(runTabId, arr);
                    } else {
                        sendCommandToPtyTab(runTabId, cmd, 420);
                    }
                } else {
                    sendCommandToPtyTab(targetId, cmd, created ? 420 : 0);
                }
                return;
            }

            const cmdColor = themeRef.current ? "\x1b[36m" : "\x1b[35m";
            const cmdLine = `\r\n${cmdColor}[Shilpi]$ ${String(detail.command)}\x1b[0m\r\n`;
            const outStr = detail.output ? String(detail.output) : "";
            const body = outStr ? `${outStr.replace(/\r?\n/g, "\r\n")}\r\n` : "";
            scanTextForPorts(proj, `${detail.command}\n${outStr}`);
            const exitCode = typeof detail.exit_code === "number" ? detail.exit_code : 0;
            const exitLine =
                exitCode === 0
                    ? `\x1b[32m[Exited with code 0]\x1b[0m\r\n`
                    : `\x1b[31m[Exited with code ${exitCode}]\x1b[0m\r\n`;
            const formatted = `${cmdLine}${body}${exitLine}`;
            appendRecentTerminalText(`$ ${String(detail.command)}\n${outStr}\n[Exited with code ${exitCode}]\n`);

            const { tabId: targetId } = pickOrCreateAgentTab(false);
            if (!targetId) return;

            const rec = termInstances.current.get(targetId);
            if (rec) {
                rec.term.write(formatted);
            } else {
                const arr = pendingAgentTermWritesByTabIdRef.current.get(targetId) || [];
                arr.push(formatted);
                pendingAgentTermWritesByTabIdRef.current.set(targetId, arr);
            }
        };

        window.addEventListener("shilpi:terminal-run", onAgentRun);
        return () => window.removeEventListener("shilpi:terminal-run", onAgentRun);
    }, [activeTabId, scanTextForPorts, shellStatesByTab, createTab, effectiveProjectCwd, sendCommandToPtyTab, appendRecentTerminalText]);

    // Clean disposal on component unmount
    useEffect(() => {
        return () => {
            if (termNotifyTimerRef.current !== null) {
                window.clearTimeout(termNotifyTimerRef.current);
                termNotifyTimerRef.current = null;
            }
            ptyCleanupsRef.current.forEach((fn) => fn());
            ptyCleanupsRef.current.clear();
            termInstances.current.forEach((rec) => {
                rec.cleanup();
                rec.term.dispose();
            });
            termInstances.current.clear();
        };
    }, []);

    const handlePasteContextMenu = async (e: React.MouseEvent, tabId: string | null) => {
        e.preventDefault();
        if (!tabId) return;
        const rec = termInstances.current.get(tabId);
        if (!rec) return;
        try {
            if (rec.term.hasSelection()) {
                await safeCopyToClipboard(rec.term.getSelection());
                rec.term.clearSelection();
            } else if (navigator.clipboard?.readText) {
                const txt = await navigator.clipboard.readText();
                if (txt) rec.term.paste(txt);
            }
            rec.term.focus();
        } catch {}
    };

    const errorCount = problems.filter((p) => p.severity === "error").length;
    const warningCount = problems.filter((p) => p.severity === "warning").length;

    /* ================= COLLAPSED BAR ================= */
    if (!isOpen) {
        return (
            <div
                onClick={onToggle}
                className="h-[38px] bg-[#f8f8fb] dark:bg-[#18181f] border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] flex items-center gap-2 px-3 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-[#1f2029] transition-colors select-none text-xs text-[#16151f] dark:text-slate-200 min-w-0 overflow-hidden"
            >
                <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
                    <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
                        <TerminalIcon size={13} className="text-[#5b46e8] dark:text-[#a78bfa] shrink-0" />
                        <span className="font-semibold text-xs whitespace-nowrap">Terminal</span>
                        <span className="text-[11px] text-[#6b6780] dark:text-slate-400 font-mono whitespace-nowrap">
                            ({projectTabs.length} open)
                        </span>
                    </div>

                    {effectiveProjectCwd && (
                        <span className="text-[10.5px] font-mono text-[#6b6780] dark:text-slate-400 truncate min-w-0 hidden md:inline">
                            {effectiveProjectCwd}
                        </span>
                    )}

                    {(errorCount > 0 || warningCount > 0) && (
                        <div className="flex items-center gap-1.5 text-[10px] font-mono shrink-0 whitespace-nowrap">
                            {errorCount > 0 && (
                                <span className="flex items-center gap-0.5 text-rose-600 dark:text-rose-400">
                                    <AlertCircle size={10} /> {errorCount}
                                </span>
                            )}
                            {warningCount > 0 && (
                                <span className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
                                    <AlertTriangle size={10} /> {warningCount}
                                </span>
                            )}
                        </div>
                    )}
                </div>
                <div className="ml-auto flex items-center gap-1.5 text-[#6b6780] dark:text-slate-400 shrink-0 whitespace-nowrap">
                    <span className="text-[10px] font-mono whitespace-nowrap">Expand</span>
                    <ChevronUp size={14} className="shrink-0" />
                </div>
            </div>
        );
    }

    const filteredOutput = outputLogs.filter((log) => log.channel === selectedOutputChannel);

    return (
        <div
            className={`flex flex-col h-full relative ${
                hideHeader
                    ? "bg-white dark:bg-[#121319]"
                    : "bg-white dark:bg-[#121319] border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08]"
            } text-[#16151f] dark:text-slate-200`}
        >
            {/* Light/Dark Adaptive Antigravity Header Bar */}
            {!hideHeader && (
                <div className="h-[36px] bg-[#f8f8fb] dark:bg-[#18181f] flex items-center justify-between px-2.5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] shrink-0 select-none relative z-30">
                    {/* Left: Problems / Output / Agent Log / Terminal / Ports Tabs */}
                    <div className="flex items-center gap-0.5 h-full shrink-0">
                        {(
                            [
                                { id: "problems", label: "Problems", count: problems.length },
                                { id: "output", label: "Output", count: 0 },
                                { id: "debug", label: "Debug Console", count: debugLogs.length },
                                { id: "agent", label: "Agent Log", count: 0 },
                                { id: "terminal", label: "Terminal", count: 0 },
                                { id: "ports", label: "Ports", count: detectedPorts.length },
                            ] as const
                        ).map((tab) => {
                            const active = activeView === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setActiveView(tab.id)}
                                    className={`relative h-full px-2.5 flex items-center gap-1.5 text-[11.5px] font-medium transition-colors ${
                                        active
                                            ? "text-[#16151f] dark:text-white font-semibold"
                                            : "text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-slate-200"
                                    }`}
                                >
                                    <span>{tab.label}</span>
                                    {tab.count > 0 && (
                                        <span
                                            className={`px-1.5 py-[1px] rounded-full text-[9.5px] font-mono leading-tight ${
                                                tab.id === "problems" && errorCount > 0
                                                    ? "bg-[#5b46e8] text-white"
                                                    : "bg-black/[0.07] dark:bg-white/10 text-[#16151f] dark:text-slate-200"
                                            }`}
                                        >
                                            {tab.count}
                                        </span>
                                    )}
                                    {active && (
                                        <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[#5b46e8] dark:bg-[#7c5cff]" />
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {/* Right Controls: Terminal Actions (Open Shell Tabs Live in Right-Edge Sidebar) */}
                    <div className="flex items-center gap-1 min-w-0 ml-2">
                        {activeView === "terminal" ? (
                            <>
                                {/* New Terminal + Shell Profile Picker */}
                                <div className="relative flex items-center shrink-0" ref={shellDropdownRef}>
                                    <button
                                        type="button"
                                        onClick={() => createTab("powershell")}
                                        className="p-1 rounded-l-md text-[#475569] dark:text-slate-300 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                                        title={`New Terminal (${effectiveProjectCwd || "workspace"})`}
                                    >
                                        <Plus size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setShowShellDropdown((prev) => !prev)}
                                        className="p-1 rounded-r-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                                        title="Select Shell Profile"
                                    >
                                        <ChevronDown size={11} />
                                    </button>

                                    {showShellDropdown && (
                                        <div className="absolute right-0 top-full mt-1.5 w-48 bg-white dark:bg-[#1e202b] rounded-xl shadow-2xl border border-black/[0.10] dark:border-white/15 p-1 z-[100] text-xs font-mono">
                                            <div className="px-2.5 py-1 text-[10px] text-[#6b6780] dark:text-slate-400 uppercase tracking-wider font-semibold">
                                                New Shell Profile
                                            </div>
                                            {availableShells.map((sh) => (
                                                <button
                                                    key={sh.id}
                                                    type="button"
                                                    onClick={() => createTab(sh.id)}
                                                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#5b46e8]/10 dark:hover:bg-[#7c5cff]/25 text-[#16151f] dark:text-slate-200 hover:text-[#5b46e8] dark:hover:text-white flex items-center justify-between transition-colors"
                                                >
                                                    <span>{sh.name}</span>
                                                    <span className="text-[10px] text-[#6b6780] dark:text-slate-400">{getShellBadgeName(sh.id)}</span>
                                                </button>
                                            ))}
                                            <div className="my-1 border-t border-black/[0.06] dark:border-white/10" />
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setShowShellDropdown(false);
                                                    handleToggleSplit();
                                                }}
                                                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-300 flex items-center gap-2 transition-colors"
                                            >
                                                <Columns size={11} />
                                                <span>{splitTabId ? "Close Split" : "Split Terminal"}</span>
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <button
                                    type="button"
                                    onClick={handleToggleSplit}
                                    className={`p-1 rounded-md transition-colors shrink-0 ${
                                        splitTabId
                                            ? "bg-[#5b46e8]/12 dark:bg-[#7c5cff]/20 text-[#5b46e8] dark:text-[#a78bfa]"
                                            : "text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                                    }`}
                                    title={splitTabId ? "Unsplit Terminal" : "Split Terminal"}
                                >
                                    <Columns size={13} />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => activeTabId && closeTab(activeTabId)}
                                    className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                    title="Kill Terminal"
                                >
                                    <Trash2 size={13} />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => handleClearTerminal(activeTabId)}
                                    className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                    title="Clear Buffer"
                                >
                                    <Eraser size={13} />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowSearch((p) => {
                                            const next = !p;
                                            if (next) setTimeout(() => searchInputRef.current?.focus(), 40);
                                            return next;
                                        });
                                    }}
                                    className={`p-1 rounded-md transition-colors shrink-0 ${
                                        showSearch
                                            ? "bg-[#5b46e8]/12 dark:bg-[#7c5cff]/20 text-[#5b46e8] dark:text-[#a78bfa]"
                                            : "text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                                    }`}
                                    title="Find in Terminal (Ctrl+F)"
                                >
                                    <Search size={12} />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => activeTabId && toggleAiPermission(activeTabId)}
                                    className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                    title={
                                        projectTabs.find((t) => t.id === activeTabId)?.aiWritable ?? true
                                            ? "AI can stream output here (click to lock)"
                                            : "AI output locked (click to unlock)"
                                    }
                                >
                                    {(projectTabs.find((t) => t.id === activeTabId)?.aiWritable ?? true) ? (
                                        <Unlock size={12} className="text-emerald-600 dark:text-emerald-400" />
                                    ) : (
                                        <Lock size={12} className="text-rose-600 dark:text-rose-400" />
                                    )}
                                </button>

                                <button
                                    type="button"
                                    onClick={() => handleRestartTerminal(activeTabId)}
                                    className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                    title="Restart Terminal"
                                >
                                    <RotateCcw size={12} />
                                </button>

                                {activeTabId && (() => {
                                    const shState = shellStatesByTab[activeTabId];
                                    const activeTabObj = projectTabs.find((t) => t.id === activeTabId);
                                    const leafCwd = (shState?.currentCwd || activeTabObj?.cwd || '').split(/[\\/]/).filter(Boolean).pop();
                                    const hasCode = shState && shState.lastExitCode !== null;
                                    return (
                                        <div className="relative shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => setShowShellHistory((p) => !p)}
                                                className="px-1.5 py-0.5 rounded-md text-[10px] font-mono border border-black/[0.08] dark:border-white/10 text-[#6b6780] dark:text-slate-300 hover:text-[#16151f] dark:hover:text-white flex items-center gap-1"
                                                title={
                                                    shState?.currentCwd
                                                        ? `Shell Integration${shState.integrated ? ' (OSC 633 active)' : ''} · CWD: ${shState.currentCwd}`
                                                        : 'Shell Integration & Command History'
                                                }
                                            >
                                                {shState?.phase === 'executing' ? (
                                                    <span className="text-[#5b46e8] dark:text-[#a78bfa]">● run</span>
                                                ) : hasCode ? (
                                                    <span className={shState.lastExitCode === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>
                                                        {shState.lastExitCode === 0 ? '✓ 0' : `✗ ${shState.lastExitCode}`}
                                                    </span>
                                                ) : (
                                                    <span>{shState?.integrated ? '◎ osc' : 'sh'}</span>
                                                )}
                                                {leafCwd && <span className="max-w-[78px] truncate opacity-80">{leafCwd}</span>}
                                            </button>

                                            {showShellHistory && (
                                                <div className="absolute right-0 top-full mt-1.5 w-72 bg-white dark:bg-[#1e202b] rounded-xl shadow-2xl border border-black/[0.10] dark:border-white/15 p-2 z-[100] text-[11px] font-mono space-y-2">
                                                    <div className="flex items-center justify-between gap-2 border-b border-black/[0.06] dark:border-white/10 pb-1.5">
                                                        <span className="font-semibold text-[#16151f] dark:text-white">
                                                            Shell Integration
                                                        </span>
                                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-[#6b6780] dark:text-slate-300">
                                                            {shState?.integrated ? 'OSC 633 Active' : 'Passive Prompt'}
                                                        </span>
                                                    </div>
                                                    {shState?.currentCwd && (
                                                        <div className="text-[10px] text-[#6b6780] dark:text-slate-400 truncate" title={shState.currentCwd}>
                                                            CWD: {shState.currentCwd}
                                                        </div>
                                                    )}
                                                    <div className="space-y-1 max-h-36 overflow-y-auto">
                                                        {shState?.history?.length ? (
                                                            [...shState.history].reverse().slice(0, 8).map((cmd, idx) => (
                                                                <button
                                                                    key={`${cmd.startedAt}-${idx}`}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        api.terminal.input({ id: activeTabId, data: `${cmd.command}\r\n` });
                                                                        setShowShellHistory(false);
                                                                    }}
                                                                    className="w-full text-left px-2 py-1 rounded hover:bg-[#5b46e8]/10 dark:hover:bg-[#7c5cff]/20 flex items-center justify-between gap-2"
                                                                >
                                                                    <span className="truncate">{cmd.command}</span>
                                                                    <span className={cmd.exitCode === 0 ? 'text-emerald-600' : 'text-rose-500'}>
                                                                        {cmd.exitCode ?? 0}
                                                                    </span>
                                                                </button>
                                                            ))
                                                        ) : (
                                                            <div className="text-[10px] text-[#6b6780] dark:text-slate-400 py-1">
                                                                No tracked commands yet. Inject OSC 633 shell hook to record commands &amp; exit codes cleanly.
                                                            </div>
                                                        )}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const snippet = getShellIntegrationSetupSnippet(activeTabObj?.shell || 'powershell');
                                                            api.terminal.input({ id: activeTabId, data: `${snippet}\r\n` });
                                                            setShowShellHistory(false);
                                                        }}
                                                        className="w-full py-1 px-2 rounded-lg bg-[#5b46e8]/10 hover:bg-[#5b46e8]/20 text-[#5b46e8] dark:text-[#a78bfa] text-[10.5px] font-medium"
                                                    >
                                                        Inject OSC 633 Shell Hook Now
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}
                            </>
                        ) : activeView === "output" ? (
                            <select
                                value={selectedOutputChannel}
                                onChange={(e) => setSelectedOutputChannel(e.target.value as any)}
                                className="px-2 py-0.5 rounded-md border border-black/[0.12] dark:border-white/15 text-[11px] bg-white dark:bg-[#121319] text-[#16151f] dark:text-slate-200 outline-none"
                            >
                                <option value="tasks">Tasks Output</option>
                                <option value="build">Build Logs</option>
                                <option value="main">Main Process</option>
                                <option value="system">System Events</option>
                                <option value="Neural Workspace">Neural Workspace</option>
                            </select>
                        ) : activeView === "debug" ? (
                            <button
                                type="button"
                                onClick={onClearDebugLogs}
                                className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                title="Clear Debug Console"
                            >
                                <Eraser size={12} />
                            </button>
                        ) : null}

                        <div className="w-px h-3.5 bg-black/[0.10] dark:bg-white/10 mx-0.5 shrink-0" />

                        {onToggleMaximize && (
                            <button
                                type="button"
                                onClick={onToggleMaximize}
                                className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                                title={isMaximized ? "Restore Panel Size" : "Maximize Panel Size"}
                            >
                                {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={onToggle}
                            className="p-1 rounded-md text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors shrink-0"
                            title="Close Panel"
                        >
                            <X size={13} />
                        </button>
                    </div>
                </div>
            )}

            {/* Working Floating Search Overlay */}
            {activeView === "terminal" && showSearch && (
                <div className="absolute top-[42px] right-4 z-40 bg-white dark:bg-[#1e202b] border border-black/[0.12] dark:border-white/15 rounded-xl shadow-xl px-2.5 py-1.5 flex items-center gap-1.5 text-xs font-mono">
                    <Search size={12} className="text-[#6b6780] dark:text-slate-400 shrink-0" />
                    <input
                        ref={searchInputRef}
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                runTerminalSearch(searchQuery, e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
                            } else if (e.key === "Escape") {
                                setShowSearch(false);
                                activeTabId && termInstances.current.get(activeTabId)?.term.clearSelection();
                            }
                        }}
                        placeholder="Find..."
                        autoFocus
                        className="w-40 px-1.5 py-0.5 rounded bg-[#f8f8fb] dark:bg-[#121319] border border-black/[0.10] dark:border-white/10 text-[11.5px] text-[#16151f] dark:text-white outline-none focus:border-[#5b46e8]"
                    />
                    <span className="text-[10px] text-[#6b6780] dark:text-slate-400 min-w-[40px] text-center">
                        {searchMatches.length > 0 ? `${activeMatchIdx + 1}/${searchMatches.length}` : searchQuery ? "0/0" : ""}
                    </span>
                    <button
                        type="button"
                        onClick={() => setCaseSensitive((c) => !c)}
                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                            caseSensitive ? "bg-[#5b46e8] text-white" : "text-[#6b6780] dark:text-slate-400 hover:bg-black/[0.05] dark:hover:bg-white/10"
                        }`}
                        title="Match Case"
                    >
                        Aa
                    </button>
                    <button
                        type="button"
                        onClick={() => runTerminalSearch(searchQuery, activeMatchIdx - 1)}
                        disabled={searchMatches.length === 0}
                        className="p-0.5 text-[#475569] dark:text-slate-300 hover:text-[#16151f] dark:hover:text-white disabled:opacity-30"
                        title="Previous Match"
                    >
                        <ChevronUp size={13} />
                    </button>
                    <button
                        type="button"
                        onClick={() => runTerminalSearch(searchQuery, activeMatchIdx + 1)}
                        disabled={searchMatches.length === 0}
                        className="p-0.5 text-[#475569] dark:text-slate-300 hover:text-[#16151f] dark:hover:text-white disabled:opacity-30"
                        title="Next Match"
                    >
                        <ChevronDown size={13} />
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setShowSearch(false);
                            activeTabId && termInstances.current.get(activeTabId)?.term.clearSelection();
                        }}
                        className="p-0.5 text-[#6b6780] dark:text-slate-400 hover:text-[#16151f] dark:hover:text-white"
                        title="Close Search"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Terminal Viewports: Each Project's XTerm DOM Node Stays Mounted & Preserved */}
            <div
                className={
                    activeView === "terminal"
                        ? "flex-1 min-h-0 w-full flex bg-white dark:bg-[#121319]"
                        : "hidden"
                }
            >
                <div className="flex-1 min-w-0 min-h-0 flex">
                    {projectTabs.length === 0 && (
                        <div className="flex-1 min-h-0 flex items-center justify-center text-[#6b6780] dark:text-slate-400 bg-white dark:bg-[#121319]">
                            <div className="text-center">
                                <TerminalIcon size={26} className="mx-auto mb-2 opacity-50 text-[#5b46e8] dark:text-[#a78bfa]" />
                                <p className="text-xs text-[#16151f] dark:text-slate-300">No terminals active</p>
                                <button
                                    type="button"
                                    onClick={() => createTab("powershell")}
                                    className="mt-2.5 px-3.5 py-1.5 bg-[#5b46e8] text-white rounded-lg text-xs font-medium hover:brightness-110 transition-colors"
                                >
                                    New Terminal
                                </button>
                            </div>
                        </div>
                    )}

                    {allTabs.map((tab) => {
                        const isInActiveProj = tab.projectId === projectKey;
                        const isPrimary = isInActiveProj && tab.id === activeTabId;
                        const isSecondary = isInActiveProj && tab.id === splitTabId && splitTabId !== activeTabId;
                        const visible = activeView === "terminal" && (isPrimary || isSecondary);
                        return (
                            <div
                                key={tab.id}
                                onClick={() => termInstances.current.get(tab.id)?.term.focus()}
                                onContextMenu={(e) => void handlePasteContextMenu(e, tab.id)}
                                style={{ order: isSecondary ? 2 : 1 }}
                                className={
                                    visible
                                        ? `flex-1 min-w-0 min-h-0 flex flex-col px-2.5 py-1.5 ${
                                              isSecondary
                                                  ? "border-l border-black/[0.08] dark:border-white/[0.08]"
                                                  : ""
                                          }`
                                        : "hidden"
                                }
                            >
                                {splitTabId && isInActiveProj && (isPrimary || isSecondary) && (
                                    <div className="text-[10px] font-mono text-[#6b6780] dark:text-slate-400 px-1 py-0.5 mb-1 border-b border-black/[0.06] dark:border-white/[0.06] flex justify-between items-center shrink-0">
                                        <span>{tab.name}</span>
                                        {isSecondary ? (
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setSplitTabByProject((prev) => ({ ...prev, [projectKey]: null }));
                                                }}
                                                className="hover:text-rose-500"
                                                title="Close split"
                                            >
                                                <X size={10} />
                                            </button>
                                        ) : (
                                            <span className="text-[9.5px] opacity-75 truncate max-w-[200px]">
                                                {tab.cwd || ""}
                                            </span>
                                        )}
                                    </div>
                                )}
                                <div
                                    ref={(el) => {
                                        if (el && !termInstances.current.has(tab.id)) {
                                            ensureXTermMounted(tab, el);
                                        }
                                    }}
                                    className="flex-1 min-h-0 w-full h-full"
                                />
                            </div>
                        );
                    })}
                </div>

                {/* VS Code-style Right-Edge Vertical Terminal Tabs Sidebar */}
                {projectTabs.length > 0 && (
                    <aside
                        aria-label="Open terminals"
                        className="w-[140px] shrink-0 border-l border-black/[0.08] dark:border-white/[0.08] bg-[#f8f9fc] dark:bg-[#161821] flex flex-col overflow-y-auto py-1 select-none"
                    >
                        {projectTabs.map((tab) => {
                            const isCur = activeTabId === tab.id;
                            const isSplit = splitTabId === tab.id && splitTabId !== activeTabId;
                            const isBusy = shellStatesByTab[tab.id]?.phase === "executing";
                            return (
                                <div
                                    key={tab.id}
                                    onClick={() => {
                                        activeTabByProjectRef.current = { ...activeTabByProjectRef.current, [projectKey]: tab.id };
                                        setActiveTabByProject((prev) => ({ ...prev, [projectKey]: tab.id }));
                                    }}
                                    onDoubleClick={(e) => handleStartRename(tab.id, tab.name, e)}
                                    title={`${tab.name}${tab.cwd ? ` · ${tab.cwd}` : ""} (double-click to rename)`}
                                    className={`group flex items-center gap-1.5 px-2 py-1 text-[11.5px] font-mono cursor-pointer border-l-2 transition-colors min-w-0 ${
                                        isCur
                                            ? "border-[#5b46e8] dark:border-[#a78bfa] bg-[#5b46e8]/[0.08] dark:bg-white/[0.08] text-[#16151f] dark:text-white font-medium"
                                            : isSplit
                                            ? "border-[#5b46e8]/40 dark:border-[#a78bfa]/40 bg-black/[0.03] dark:bg-white/[0.04] text-[#16151f] dark:text-slate-200"
                                            : "border-transparent text-[#6b6780] dark:text-slate-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-slate-200"
                                    }`}
                                >
                                    <TerminalIcon
                                        size={12}
                                        className={`shrink-0 ${
                                            isCur
                                                ? "text-[#5b46e8] dark:text-[#a78bfa]"
                                                : "text-[#6b6780] dark:text-slate-400"
                                        }`}
                                    />
                                    {editingTabId === tab.id ? (
                                        <input
                                            type="text"
                                            value={editingTabName}
                                            onChange={(e) => setEditingTabName(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") handleCommitRename(tab.id);
                                                if (e.key === "Escape") setEditingTabId(null);
                                            }}
                                            onBlur={() => handleCommitRename(tab.id)}
                                            autoFocus
                                            className="flex-1 min-w-0 px-1 py-0 border border-[#5b46e8] rounded text-[11px] bg-white dark:bg-[#121319] text-[#16151f] dark:text-white outline-none"
                                        />
                                    ) : (
                                        <span className="flex-1 min-w-0 truncate">{tab.name}</span>
                                    )}
                                    {isBusy && (
                                        <span
                                            className="w-1.5 h-1.5 rounded-full bg-[#5b46e8] dark:bg-[#a78bfa] animate-pulse shrink-0"
                                            title="Command running"
                                        />
                                    )}
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            closeTab(tab.id);
                                        }}
                                        className={`shrink-0 p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12] hover:text-rose-500 transition-opacity ${
                                            isCur ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-80 hover:!opacity-100"
                                        }`}
                                        title="Kill terminal"
                                    >
                                        <X size={10} />
                                    </button>
                                </div>
                            );
                        })}
                    </aside>
                )}
            </div>

            {activeView === "debug" && (
                <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-[#121319] font-mono text-xs text-[#16151f] dark:text-slate-200">
                    <div ref={debugScrollRef} className="flex-1 overflow-y-auto p-3 space-y-1">
                        {debugLogs.length === 0 ? (
                            <div className="py-8 text-center text-[#6b6780] dark:text-slate-500 space-y-1.5">
                                <Bug size={20} className="mx-auto opacity-50 text-[#5b46e8] dark:text-[#a78bfa]" />
                                <div>Debug Console ready</div>
                                <div className="text-[10.5px] opacity-80">
                                    Start a Run & Debug session (F5) to stream stdout/stderr and evaluate expressions.
                                </div>
                            </div>
                        ) : (
                            debugLogs.map((entry) => {
                                const isErr = entry.category === "stderr" || entry.category === "error";
                                const isInput = entry.category === "input";
                                const isResult = entry.category === "result";
                                return (
                                    <div
                                        key={entry.id}
                                        className={`leading-relaxed whitespace-pre-wrap break-all ${
                                            isErr
                                                ? "text-rose-600 dark:text-rose-400"
                                                : isInput
                                                ? "text-[#5b46e8] dark:text-[#b4a0ff] font-medium"
                                                : isResult
                                                ? "text-emerald-700 dark:text-emerald-300"
                                                : "text-[#16151f] dark:text-slate-200"
                                        }`}
                                    >
                                        {isInput ? `> ${entry.text}` : entry.text}
                                    </div>
                                );
                            })
                        )}
                    </div>
                    <div className="px-3 py-1.5 border-t border-black/[0.08] dark:border-white/[0.08] flex items-center gap-2 bg-[#fafbfe] dark:bg-[#161722] shrink-0">
                        <span className="text-[#5b46e8] dark:text-[#a78bfa] font-bold">&gt;</span>
                        <input
                            type="text"
                            value={debugReplInput}
                            onChange={(e) => setDebugReplInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && debugReplInput.trim()) {
                                    const expr = debugReplInput.trim();
                                    setDebugReplHistory((h) => [expr, ...h.slice(0, 49)]);
                                    setDebugHistIdx(-1);
                                    setDebugReplInput("");
                                    void onDebugEvaluate?.(expr);
                                } else if (e.key === "ArrowUp" && debugReplHistory.length > 0) {
                                    e.preventDefault();
                                    const nextIdx = Math.min(debugReplHistory.length - 1, debugHistIdx + 1);
                                    setDebugHistIdx(nextIdx);
                                    setDebugReplInput(debugReplHistory[nextIdx] || "");
                                } else if (e.key === "ArrowDown") {
                                    e.preventDefault();
                                    if (debugHistIdx <= 0) {
                                        setDebugHistIdx(-1);
                                        setDebugReplInput("");
                                    } else {
                                        const nextIdx = debugHistIdx - 1;
                                        setDebugHistIdx(nextIdx);
                                        setDebugReplInput(debugReplHistory[nextIdx] || "");
                                    }
                                }
                            }}
                            disabled={!debugActive}
                            placeholder={debugActive ? "Evaluate expression in active debug session..." : "Start debugging to evaluate expressions..."}
                            className="flex-1 bg-transparent text-xs outline-none text-[#16151f] dark:text-white placeholder:text-[#8a879c] disabled:opacity-50"
                        />
                    </div>
                </div>
            )}

            {activeView === "output" && (
                <div className="flex-1 p-3 overflow-y-auto bg-white dark:bg-[#121319] font-mono text-xs space-y-1 text-[#16151f] dark:text-slate-200">
                    {filteredOutput.length === 0 ? (
                        <div className="text-center py-8 text-[#6b6780] dark:text-slate-500">
                            No output logs in channel "{selectedOutputChannel}"
                        </div>
                    ) : (
                        filteredOutput.map((log) => (
                            <div key={log.id} className="leading-relaxed">
                                <span className="text-[10px] text-[#6b6780] dark:text-slate-500 mr-2">
                                    {new Date(log.timestamp).toLocaleTimeString()}
                                </span>
                                <span>{log.text}</span>
                            </div>
                        ))
                    )}
                </div>
            )}

            {activeView === "agent" && (
                <div className="flex-1 p-3 overflow-y-auto bg-white dark:bg-[#121319] font-mono text-xs space-y-2 text-[#16151f] dark:text-slate-200">
                    {agentLogs.length === 0 ? (
                        <div className="text-center py-8 text-[#6b6780] dark:text-slate-500">
                            <Bot size={22} className="mx-auto mb-2 opacity-50 text-[#5b46e8] dark:text-[#a78bfa]" />
                            <span>No agent activities logged yet</span>
                        </div>
                    ) : (
                        agentLogs.map((log) => (
                            <div key={log.id} className="p-2.5 rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-[#f8f8fb] dark:bg-white/[0.03]">
                                <div className="flex items-center justify-between text-[10px] text-[#6b6780] dark:text-slate-400 mb-1">
                                    <span className="font-semibold uppercase text-[#5b46e8] dark:text-[#a78bfa]">{log.role}</span>
                                    <span>{new Date(log.timestamp).toLocaleTimeString()}</span>
                                </div>
                                <div className="whitespace-pre-wrap">{log.content}</div>
                            </div>
                        ))
                    )}
                </div>
            )}

            {activeView === "ports" && (
                <div className="flex-1 p-3 overflow-y-auto bg-white dark:bg-[#121319] text-xs text-[#16151f] dark:text-slate-200">
                    {detectedPorts.length === 0 ? (
                        <div className="py-8 text-center text-[#6b6780] dark:text-slate-500 space-y-1.5">
                            <Globe size={20} className="mx-auto opacity-50 text-[#5b46e8] dark:text-[#a78bfa]" />
                            <div>No active forwarded ports detected yet</div>
                            <div className="text-[10.5px] opacity-80">
                                Local servers printed to Terminal (e.g. http://localhost:3000) appear here automatically.
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-1 font-mono">
                            {detectedPorts.map((p) => (
                                <div
                                    key={p.port}
                                    className="px-3 py-2 rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-[#f8f8fb] dark:bg-white/[0.03] flex items-center justify-between"
                                >
                                    <div className="flex items-center gap-3">
                                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px]">
                                            :{p.port}
                                        </span>
                                        <span>{p.url}</span>
                                        <span className="text-[10.5px] text-[#6b6780] dark:text-slate-400">{p.label}</span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => void safeCopyToClipboard(p.url)}
                                            className="p-1.5 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/10 text-[#6b6780] dark:text-slate-300"
                                            title="Copy URL"
                                        >
                                            <Copy size={12} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (window.electronAPI?.system?.openUrl) {
                                                    window.electronAPI.system.openUrl(p.url);
                                                } else {
                                                    window.open(p.url, "_blank");
                                                }
                                            }}
                                            className="px-2.5 py-1 rounded-lg bg-[#5b46e8]/12 dark:bg-[#7c5cff]/25 hover:bg-[#5b46e8]/20 text-[#5b46e8] dark:text-[#d8b4fe] flex items-center gap-1 text-[11px]"
                                        >
                                            <ExternalLink size={11} />
                                            <span>Open</span>
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {activeView === "problems" && (
                <div className="flex-1 p-2 overflow-y-auto bg-white dark:bg-[#121319] font-mono text-xs">
                    {problems.length === 0 ? (
                        <div className="py-8 text-center text-[#6b6780] dark:text-slate-500 space-y-1">
                            <Check size={20} className="mx-auto text-emerald-600 dark:text-emerald-400" />
                            <div>No problems detected in workspace</div>
                        </div>
                    ) : (
                        <div className="space-y-0.5">
                            {problems.map((p) => {
                                const basename = p.filePath.split(/[\\/]/).pop() || p.filePath;
                                return (
                                    <div
                                        key={p.id}
                                        onClick={() => onOpenFile?.(p.filePath, p.startLineNumber, p.startColumn)}
                                        className="group px-2.5 py-1.5 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer flex items-center justify-between transition-colors"
                                        title={`Jump to ${p.filePath}:${p.startLineNumber}:${p.startColumn}`}
                                    >
                                        <div className="flex items-center gap-2 min-w-0 pr-2">
                                            {p.severity === "error" ? (
                                                <AlertCircle size={13} className="text-rose-600 dark:text-rose-400 shrink-0" />
                                            ) : p.severity === "warning" ? (
                                                <AlertTriangle size={13} className="text-amber-600 dark:text-amber-400 shrink-0" />
                                            ) : (
                                                <Info size={13} className="text-sky-600 dark:text-sky-400 shrink-0" />
                                            )}
                                            <span className="text-[#16151f] dark:text-slate-200 truncate font-sans text-xs">{p.message}</span>
                                        </div>
                                        <div className="flex items-center gap-2 text-[10px] text-[#6b6780] dark:text-slate-400 shrink-0 font-mono">
                                            <span>{basename}</span>
                                            <span>
                                                [{p.startLineNumber}, {p.startColumn}]
                                            </span>
                                            <ArrowRight size={10} className="opacity-0 group-hover:opacity-100 text-[#5b46e8] dark:text-[#a78bfa]" />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
