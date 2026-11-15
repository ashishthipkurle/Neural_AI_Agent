"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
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
    Check
} from "lucide-react";
import "xterm/css/xterm.css";
import { api } from "../../lib/api";
import type { AvailableShell } from "../../types/electron";

export interface TerminalTab {
    id: string;
    name: string;
    shell: string;
    cwd: string;
    aiWritable: boolean;
}

interface TerminalPanelProps {
    isOpen: boolean;
    onToggle: () => void;
    cwd?: string;
    hideHeader?: boolean;
    onOpenFile?: (filePath: string, line?: number, col?: number) => void;
}

const DEFAULT_CWD = "D:\\All Projects\\My AI Agent\\generated";

interface TermInstanceRecord {
    term: XTerm;
    fit: FitAddon;
    cleanup: () => void;
}

export default function TerminalPanel({
    isOpen,
    onToggle,
    cwd,
    hideHeader = false,
    onOpenFile
}: TerminalPanelProps) {
    const [tabs, setTabs] = useState<TerminalTab[]>([]);
    const [activeTabId, setActiveTabId] = useState<string | null>(null);
    const [splitTabId, setSplitTabId] = useState<string | null>(null);
    const [availableShells, setAvailableShells] = useState<AvailableShell[]>([
        { id: "powershell", name: "PowerShell", path: "powershell.exe" },
        { id: "cmd", name: "Command Prompt", path: "cmd.exe" }
    ]);
    const [showShellDropdown, setShowShellDropdown] = useState(false);
    const [restoreAttempted, setRestoreAttempted] = useState(false);

    // References to container elements
    const primaryContainerRef = useRef<HTMLDivElement>(null);
    const secondaryContainerRef = useRef<HTMLDivElement>(null);
    const termInstances = useRef<Map<string, TermInstanceRecord>>(new Map());

    /* ========================= FETCH AVAILABLE SHELLS ========================= */
    useEffect(() => {
        if (api?.terminal?.getAvailableShells) {
            api.terminal.getAvailableShells().then((shells) => {
                if (shells && shells.length > 0) {
                    setAvailableShells(shells);
                }
            }).catch((err) => {
                console.warn("Could not fetch available shells:", err);
            });
        }
    }, []);

    /* =========================== CREATE TAB ============================ */
    const createTab = useCallback((shellType = "powershell") => {
        const id = crypto.randomUUID();
        const effectiveCwd = cwd || DEFAULT_CWD;
        const shellObj = availableShells.find((s) => s.id === shellType);
        const name = shellObj ? shellObj.name : shellType;

        const newTab: TerminalTab = {
            id,
            name,
            shell: shellType,
            cwd: effectiveCwd,
            aiWritable: true,
        };

        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(id);
        setShowShellDropdown(false);

        api.terminal.create({
            id,
            cwd: effectiveCwd,
            shell: shellType,
        });

        return id;
    }, [cwd, availableShells]);

    /* ========================= RESTORE TABS ========================= */
    useEffect(() => {
        const saved = localStorage.getItem("terminal-tabs");
        if (saved) {
            try {
                const parsed: TerminalTab[] = JSON.parse(saved);
                if (parsed.length > 0) {
                    const effectiveCwd = cwd || DEFAULT_CWD;
                    const updatedTabs = parsed.map((tab) => ({ ...tab, cwd: effectiveCwd }));
                    setTabs(updatedTabs);
                    setActiveTabId(updatedTabs[0].id);
                    updatedTabs.forEach((tab) => {
                        api.terminal.create({
                            id: tab.id,
                            cwd: tab.cwd,
                            shell: tab.shell,
                        });
                    });
                }
            } catch (e) {
                console.error("Failed to restore terminal sessions:", e);
            }
        }
        setRestoreAttempted(true);
    }, []);

    // Auto-create initial tab if empty
    useEffect(() => {
        if (!isOpen || !restoreAttempted || tabs.length > 0) return;
        if (!api?.terminal) return;
        createTab("powershell");
    }, [isOpen, restoreAttempted, tabs.length, createTab]);

    // Save tabs to localStorage
    useEffect(() => {
        const tabData = tabs.map(({ id, name, shell, cwd, aiWritable }) => ({
            id, name, shell, cwd, aiWritable
        }));
        localStorage.setItem("terminal-tabs", JSON.stringify(tabData));
    }, [tabs]);

    /* ========================= CLOSE TAB ========================= */
    const closeTab = useCallback((tabId: string) => {
        api.terminal.kill(tabId);

        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.cleanup();
            instance.term.dispose();
            termInstances.current.delete(tabId);
        }

        if (splitTabId === tabId) {
            setSplitTabId(null);
        }

        setTabs((prev) => {
            const remaining = prev.filter((t) => t.id !== tabId);
            if (activeTabId === tabId && remaining.length > 0) {
                setActiveTabId(remaining[remaining.length - 1].id);
            } else if (remaining.length === 0) {
                setActiveTabId(null);
            }
            return remaining;
        });
    }, [activeTabId, splitTabId]);

    /* ======================= CLEAR TERMINAL ====================== */
    const handleClearTerminal = (tabId: string | null) => {
        if (!tabId) return;
        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.term.clear();
        }
    };

    /* ===================== RESTART TERMINAL ===================== */
    const handleRestartTerminal = (tabId: string | null) => {
        if (!tabId) return;
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab) return;

        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.term.write("\r\n\x1b[33m--- Restarting Terminal Session ---\x1b[0m\r\n");
        }

        api.terminal.kill(tabId);
        setTimeout(() => {
            api.terminal.create({
                id: tabId,
                cwd: tab.cwd,
                shell: tab.shell
            });
        }, 100);
    };

    /* ====================== TOGGLE SPLIT PANE ===================== */
    const handleToggleSplit = () => {
        if (splitTabId) {
            setSplitTabId(null);
        } else {
            // Find another tab or create one
            const other = tabs.find((t) => t.id !== activeTabId);
            if (other) {
                setSplitTabId(other.id);
            } else {
                const newId = createTab("cmd");
                setSplitTabId(newId);
            }
        }
    };

    /* ================= TOGGLE AI PERMISSION ================= */
    const toggleAiPermission = useCallback((tabId: string) => {
        setTabs((prev) =>
            prev.map((t) =>
                t.id === tabId ? { ...t, aiWritable: !t.aiWritable } : t
            )
        );
    }, []);

    /* ================= SETUP XTERM INSTANCE HELPER ================= */
    const setupXTerm = useCallback((tabId: string, containerEl: HTMLDivElement) => {
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab) return;

        // If instance already exists, re-mount it into the container
        let existing = termInstances.current.get(tabId);
        if (existing) {
            containerEl.innerHTML = "";
            existing.term.open(containerEl);
            existing.fit.fit();
            return;
        }

        containerEl.innerHTML = "";

        const term = new XTerm({
            fontFamily: "Geist Mono, JetBrains Mono, Consolas, monospace",
            fontSize: 12.5,
            cursorBlink: true,
            cursorStyle: "block",
            theme: {
                background: "#ffffff",
                foreground: "#16151f",
                cursor: "#7c5cff",
                cursorAccent: "#ffffff",
                selectionBackground: "rgba(124, 92, 255, 0.22)",
                black: "#16151f",
                red: "#e5484d",
                green: "#0f9d74",
                yellow: "#d97706",
                blue: "#0ea5e9",
                magenta: "#7c5cff",
                cyan: "#0284c7",
                white: "#6d6b80",
            },
        });

        const fit = new FitAddon();
        term.loadAddon(fit);

        // Clickable Links Provider (Web URLs & file:line)
        term.registerLinkProvider({
            provideLinks(bufferLineNumber, callback) {
                const line = term.buffer.active.getLine(bufferLineNumber - 1);
                if (!line) return callback(undefined);
                const lineText = line.translateToString(true);
                const links: any[] = [];

                // 1. URLs (http/https)
                const urlRegex = /https?:\/\/[^\s"'<>\(\)]+/g;
                let match: RegExpExecArray | null;
                while ((match = urlRegex.exec(lineText)) !== null) {
                    const url = match[0];
                    const startIndex = match.index + 1;
                    links.push({
                        range: {
                            start: { x: startIndex, y: bufferLineNumber },
                            end: { x: startIndex + url.length - 1, y: bufferLineNumber }
                        },
                        text: url,
                        activate: () => {
                            if (window.electronAPI?.system?.openUrl) {
                                window.electronAPI.system.openUrl(url);
                            } else {
                                window.open(url, "_blank");
                            }
                        }
                    });
                }

                // 2. File:Line links (e.g. src/index.ts:42, D:\folder\file.js:10:5)
                const fileRegex = /(?:^|[\s"'\(])(([a-zA-Z]:[\\/][^\s:"'\)]+|\.{1,2}[\\/][^\s:"'\)]+|[a-zA-Z0-9_\-\./\\]+\.[a-zA-Z0-9_]+)(?::(\d+))?(?::(\d+))?)/g;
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
                            end: { x: matchStartInLine + fullMatch.length - 1, y: bufferLineNumber }
                        },
                        text: fullMatch,
                        activate: () => {
                            if (onOpenFile) {
                                onOpenFile(rawPath, lineNum, colNum);
                            }
                        }
                    });
                }

                callback(links);
            }
        });

        term.open(containerEl);
        fit.fit();
        term.focus();

        const cleanupData = api.terminal.onData(tabId, (data: string) => {
            term.write(data);
        });

        const cleanupExit = api.terminal.onExit(tabId, (code: number) => {
            term.write(`\r\n\x1b[31m[Process exited with code ${code}]\x1b[0m\r\n`);
        });

        term.onData((data) => {
            const currentTab = tabs.find((t) => t.id === tabId);
            if (!currentTab?.aiWritable) return;
            api.terminal.input({ id: tabId, data });
        });

        const handleResize = () => {
            fit.fit();
            if (api.terminal) {
                api.terminal.resize({
                    id: tabId,
                    cols: term.cols,
                    rows: term.rows,
                });
            }
        };

        window.addEventListener("resize", handleResize);
        handleResize();

        const observer = new ResizeObserver(() => {
            handleResize();
        });
        observer.observe(containerEl);

        const cleanup = () => {
            window.removeEventListener("resize", handleResize);
            observer.disconnect();
            cleanupData();
            cleanupExit();
        };

        termInstances.current.set(tabId, { term, fit, cleanup });
    }, [tabs, onOpenFile]);

    /* ================= INITIALIZE PRIMARY PANE ================= */
    useEffect(() => {
        if (!isOpen || !primaryContainerRef.current || !activeTabId) return;
        setupXTerm(activeTabId, primaryContainerRef.current);
    }, [isOpen, activeTabId, setupXTerm]);

    /* ================= INITIALIZE SECONDARY PANE (SPLIT) ================= */
    useEffect(() => {
        if (!isOpen || !splitTabId || !secondaryContainerRef.current) return;
        setupXTerm(splitTabId, secondaryContainerRef.current);
    }, [isOpen, splitTabId, setupXTerm]);

    /* ================================ UI RENDER ================================ */
    if (!isOpen) {
        return (
            <div
                onClick={onToggle}
                className="h-[38px] bg-[#f5f6fb]/95 border-t border-[rgba(22,21,40,0.08)] flex items-center px-3 cursor-pointer hover:bg-black/[0.03] transition-colors select-none text-xs text-[#16151f]"
            >
                <div className="flex items-center gap-2">
                    <TerminalIcon size={13} className="text-[#5838d6]" />
                    <span className="font-semibold text-xs">Terminal</span>
                    <span className="text-[11px] text-[#8a879c] font-mono">({tabs.length} open)</span>
                </div>
                <div className="ml-auto flex items-center gap-2 text-[#6d6b80]">
                    <span className="text-[10px] font-mono text-[#8a879c]">Click to expand</span>
                    <ChevronUp size={14} />
                </div>
            </div>
        );
    }

    return (
        <div className={`flex flex-col h-full ${hideHeader ? 'bg-transparent' : 'bg-white border-t border-[rgba(22,21,40,0.08)]'}`}>
            {/* Tab Bar & Action Controls */}
            {!hideHeader && (
                <div className="h-[38px] bg-[#f5f6fb]/90 flex items-center px-2 border-b border-[rgba(22,21,40,0.08)] overflow-x-auto shrink-0 select-none relative">
                    <div className="flex items-center gap-1 shrink-0">
                        <span className="text-[10px] uppercase font-semibold text-[#8a879c] px-1 mr-1">Views:</span>
                        <button className="px-2.5 py-1 rounded-md text-xs font-medium bg-[#7c5cff]/10 text-[#5838d6]">
                            Terminal
                        </button>
                    </div>

                    <div className="w-px h-3.5 bg-[rgba(22,21,40,0.12)] mx-2 shrink-0" />

                    {/* Shell tabs */}
                    <div className="flex items-center gap-1 overflow-x-auto">
                        {tabs.map((tab) => (
                            <div
                                key={tab.id}
                                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono cursor-pointer group transition-colors ${
                                    activeTabId === tab.id
                                        ? "bg-white border border-[rgba(22,21,40,0.10)] text-[#16151f] shadow-xs"
                                        : "text-[#6d6b80] hover:bg-black/[0.03] hover:text-[#16151f]"
                                }`}
                                onClick={() => setActiveTabId(tab.id)}
                            >
                                <TerminalIcon size={11} className="text-[#7c5cff]" />
                                <span>{tab.name}</span>
                                {/* AI Permission Indicator */}
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        toggleAiPermission(tab.id);
                                    }}
                                    className="ml-1 opacity-60 hover:opacity-100"
                                    title={tab.aiWritable ? "AI can type (click to lock)" : "AI locked (click to unlock)"}
                                >
                                    {tab.aiWritable ? (
                                        <Unlock size={10} className="text-[#0f9d74]" />
                                    ) : (
                                        <Lock size={10} className="text-[#e5484d]" />
                                    )}
                                </button>
                                {/* Close Button */}
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        closeTab(tab.id);
                                    }}
                                    className="ml-1 opacity-0 group-hover:opacity-60 hover:opacity-100"
                                >
                                    <X size={11} />
                                </button>
                            </div>
                        ))}
                    </div>

                    {/* Action controls */}
                    <div className="ml-auto flex items-center gap-1 text-[#6d6b80] shrink-0 pl-2">
                        {/* Shell Dropdown / Plus Button */}
                        <div className="relative">
                            <button
                                onClick={() => setShowShellDropdown((prev) => !prev)}
                                className="h-6 px-2 flex items-center gap-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] text-xs transition-colors"
                                title="New terminal shell"
                            >
                                <Plus size={12} />
                                <ChevronDown size={11} />
                            </button>

                            {showShellDropdown && (
                                <div
                                    className="absolute right-0 top-full mt-1 w-44 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] p-1 z-50 text-xs font-mono"
                                >
                                    <div className="px-2 py-1 text-[10px] text-[#8a879c] uppercase font-semibold">
                                        Select Shell
                                    </div>
                                    {availableShells.map((sh) => (
                                        <button
                                            key={sh.id}
                                            onClick={() => createTab(sh.id)}
                                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between text-[#16151f] transition-colors"
                                        >
                                            <span>{sh.name}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Split Toggle */}
                        <button
                            onClick={handleToggleSplit}
                            className={`p-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] transition-colors ${
                                splitTabId ? "text-[#5838d6] bg-[#7c5cff]/15" : ""
                            }`}
                            title={splitTabId ? "Close Split Pane" : "Split Terminal (Side-by-side)"}
                        >
                            <Columns size={13} />
                        </button>

                        {/* Clear Active Terminal */}
                        <button
                            onClick={() => handleClearTerminal(activeTabId)}
                            className="p-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                            title="Clear Terminal"
                        >
                            <Trash2 size={13} />
                        </button>

                        {/* Restart Active Terminal */}
                        <button
                            onClick={() => handleRestartTerminal(activeTabId)}
                            className="p-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                            title="Restart Terminal"
                        >
                            <RotateCcw size={13} />
                        </button>

                        {/* Collapse */}
                        <button
                            onClick={onToggle}
                            className="ml-1 p-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                            title="Collapse Terminal"
                        >
                            <ChevronDown size={14} />
                        </button>
                    </div>
                </div>
            )}

            {/* Terminal Body */}
            {tabs.length === 0 ? (
                <div className="flex-1 min-h-0 flex items-center justify-center text-[#8a879c]">
                    <div className="text-center">
                        <TerminalIcon size={28} className="mx-auto mb-2 opacity-40 text-[#5838d6]" />
                        <p className="text-xs">No terminals active</p>
                        <button
                            onClick={() => createTab("powershell")}
                            className="mt-2 px-3 py-1 bg-[#5838d6] text-white rounded-lg text-xs hover:bg-[#492bc4] transition-colors"
                        >
                            New Terminal
                        </button>
                    </div>
                </div>
            ) : splitTabId ? (
                /* Split Panes (2 Side-by-side) */
                <div className="flex-1 min-h-0 flex divide-x divide-[rgba(22,21,40,0.08)] bg-white">
                    <div className="flex-1 min-h-0 flex flex-col p-1">
                        <div className="text-[10px] font-mono text-[#8a879c] px-2 py-0.5 border-b border-[rgba(22,21,40,0.06)] flex justify-between items-center">
                            <span>Pane 1: {tabs.find((t) => t.id === activeTabId)?.name || "Active"}</span>
                            <span className="text-[9px] text-[#0f9d74]">online</span>
                        </div>
                        <div ref={primaryContainerRef} className="flex-1 min-h-0 w-full" />
                    </div>

                    <div className="flex-1 min-h-0 flex flex-col p-1">
                        <div className="text-[10px] font-mono text-[#8a879c] px-2 py-0.5 border-b border-[rgba(22,21,40,0.06)] flex justify-between items-center">
                            <span>Pane 2: {tabs.find((t) => t.id === splitTabId)?.name || "Secondary"}</span>
                            <button
                                onClick={() => setSplitTabId(null)}
                                className="hover:text-red-500"
                                title="Close split"
                            >
                                <X size={10} />
                            </button>
                        </div>
                        <div ref={secondaryContainerRef} className="flex-1 min-h-0 w-full" />
                    </div>
                </div>
            ) : (
                /* Single Active Pane */
                <div ref={primaryContainerRef} className="flex-1 min-h-0 w-full p-1 bg-white" />
            )}
        </div>
    );
}
