"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import { Terminal as XTerm } from "xterm";
import { FitAddon } from "xterm-addon-fit";
import { ChevronUp, ChevronDown, Plus, X, Terminal as TerminalIcon, Lock, Unlock } from "lucide-react";
import "xterm/css/xterm.css";
import { api } from "../../lib/api";

type ShellType = "powershell" | "cmd";

interface TerminalTab {
    id: string;
    name: string;
    shell: ShellType;
    cwd: string;
    aiWritable: boolean;
}

interface TerminalPanelProps {
    isOpen: boolean;
    onToggle: () => void;
    cwd?: string;
    hideHeader?: boolean;
}

const DEFAULT_CWD = "D:\\All Projects\\My AI Agent\\generated";

export default function TerminalPanel({ isOpen, onToggle, cwd, hideHeader = false }: TerminalPanelProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [tabs, setTabs] = useState<TerminalTab[]>([]);
    const [activeTabId, setActiveTabId] = useState<string | null>(null);
    const [restoreAttempted, setRestoreAttempted] = useState(false);
    const termInstances = useRef<Map<string, { term: XTerm; fit: FitAddon; cleanup: () => void }>>(new Map());

    /* =========================== CREATE TAB ============================ */

    const createTab = useCallback((shell: ShellType = "powershell") => {
        const id = crypto.randomUUID();
        // Use provided cwd or fallback to default
        const effectiveCwd = cwd || DEFAULT_CWD;

        const newTab: TerminalTab = {
            id,
            name: shell === "powershell" ? "PowerShell" : "CMD",
            shell,
            cwd: effectiveCwd,
            aiWritable: true,
        };

        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(id);

        // Create PTY session
        api.terminal.create({
            id,
            cwd: effectiveCwd,
            shell,
        });
    }, [cwd]);

    useEffect(() => {
        console.log("DEBUG: TerminalPanel mounted. API:", api);
        if (!api?.terminal) console.error("CRITICAL: Electron API not available!");
        else console.log("DEBUG: Terminal API found:", api.terminal);
    }, []);

    /* ========================= SESSION RESTORE ========================= */

    useEffect(() => {
        const saved = localStorage.getItem("terminal-tabs");
        if (saved) {
            try {
                const parsed: TerminalTab[] = JSON.parse(saved);
                if (parsed.length > 0) {
                    // Override saved cwd with the current project cwd if available
                    const effectiveCwd = cwd || DEFAULT_CWD;
                    const updatedTabs = parsed.map((tab) => ({ ...tab, cwd: effectiveCwd }));
                    setTabs(updatedTabs);
                    setActiveTabId(updatedTabs[0].id);
                    // Recreate PTY sessions with the current project cwd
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

    // If opened and no restored tabs exist, create a default PowerShell tab so the terminal is usable.
    useEffect(() => {
        if (!isOpen) return;
        if (!restoreAttempted) return;
        if (tabs.length > 0) return;

        // Avoid auto-creating if the API isn't available.
        if (!api?.terminal) return;

        createTab("powershell");
    }, [isOpen, restoreAttempted, tabs.length, createTab]);

    // Save tabs to localStorage whenever they change
    useEffect(() => {
        const tabData = tabs.map(({ id, name, shell, cwd, aiWritable }) => ({
            id, name, shell, cwd, aiWritable
        }));
        localStorage.setItem("terminal-tabs", JSON.stringify(tabData));
    }, [tabs]);

    /* =============== RESET TERMINALS WHEN PROJECT CHANGES ============== */

    const prevCwdRef = useRef<string | undefined>(cwd);

    useEffect(() => {
        // Skip the very first render (initial mount) — restore handler takes care of it
        if (!restoreAttempted) return;
        // Only act when cwd actually changes to a *different* value
        if (cwd === prevCwdRef.current) return;
        prevCwdRef.current = cwd;

        if (!cwd) return;

        // Tear down every existing terminal tab
        tabs.forEach((tab) => {
            api.terminal.kill(tab.id);
            const instance = termInstances.current.get(tab.id);
            if (instance) {
                instance.cleanup();
                instance.term.dispose();
                termInstances.current.delete(tab.id);
            }
        });

        // Clear old tabs and create a fresh one at the new project directory
        setTabs([]);
        setActiveTabId(null);
        localStorage.removeItem("terminal-tabs");

        // Small delay so React can flush the empty state before creating new tab
        setTimeout(() => {
            createTab("powershell");
        }, 50);
    }, [cwd, restoreAttempted]);

    /* ============================ CLOSE TAB ============================ */

    const closeTab = useCallback((tabId: string) => {
        // Kill PTY session
        // Kill PTY session
        api.terminal.kill(tabId);

        // Dispose xterm instance
        const instance = termInstances.current.get(tabId);
        if (instance) {
            instance.cleanup();
            instance.term.dispose();
            termInstances.current.delete(tabId);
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
    }, [activeTabId]);

    /* ======================= TOGGLE AI PERMISSION ====================== */

    const toggleAiPermission = useCallback((tabId: string) => {
        setTabs((prev) =>
            prev.map((t) =>
                t.id === tabId ? { ...t, aiWritable: !t.aiWritable } : t
            )
        );
    }, []);

    /* ======================== INITIALIZE TERMINAL ====================== */

    useEffect(() => {
        if (!isOpen || !containerRef.current || !activeTabId) return;

        const tab = tabs.find((t) => t.id === activeTabId);
        if (!tab) return;

        // Check if already initialized
        if (termInstances.current.has(activeTabId)) {
            // Just show the existing terminal
            const instance = termInstances.current.get(activeTabId)!;
            containerRef.current.innerHTML = "";
            instance.term.open(containerRef.current);
            instance.fit.fit();
            return;
        }

        // Clear container
        containerRef.current.innerHTML = "";

        // Create new xterm instance
        const term = new XTerm({
            fontFamily: "JetBrains Mono, Consolas, monospace",
            fontSize: 13,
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
        term.open(containerRef.current);
        fit.fit();
        term.focus();

        // Subscribe to PTY data

        // Subscribe to PTY data
        let cleanupData = () => { };
        let cleanupExit = () => { };

        cleanupData = api.terminal.onData(activeTabId, (data: string) => {
            term.write(data);
        });

        cleanupExit = api.terminal.onExit(activeTabId, (code: number) => {
            term.write(`\r\n\x1b[31m[Process exited with code ${code}]\x1b[0m\r\n`);
        });

        // Handle user input - respects AI permission
        term.onData((data) => {
            const currentTab = tabs.find((t) => t.id === activeTabId);
            if (!currentTab?.aiWritable) {
                // Show lock indicator if AI tries to write when locked
                return;
            }
            api.terminal.input({ id: activeTabId, data });
        });

        // Handle resize
        const handleResize = () => {
            fit.fit();
            if (api.terminal) {
                api.terminal.resize({
                    id: activeTabId,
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

        if (containerRef.current) observer.observe(containerRef.current);

        // Store instance
        const cleanup = () => {
            window.removeEventListener("resize", handleResize);
            observer.disconnect();
            cleanupData();
            cleanupExit();
        };

        termInstances.current.set(activeTabId, { term, fit, cleanup });

        return () => {
            window.removeEventListener("resize", handleResize);
            observer.disconnect();
        };
    }, [activeTabId, isOpen, tabs]);

    /* ================================ UI ================================ */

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
            {/* Tab Bar */}
            {!hideHeader && (
                <div className="h-[38px] bg-[#f5f6fb]/90 flex items-center px-2 border-b border-[rgba(22,21,40,0.08)] overflow-x-auto shrink-0 select-none">
                    <div className="flex items-center gap-1">
                        <span className="text-[10px] uppercase font-semibold text-[#8a879c] px-1 mr-1">Views:</span>
                        <button className="px-2.5 py-1 rounded-md text-xs font-medium bg-[#7c5cff]/10 text-[#5838d6]">
                            Terminal
                        </button>
                        <button className="px-2.5 py-1 rounded-md text-xs font-medium text-[#6d6b80] hover:bg-black/[0.04] hover:text-[#16151f]">
                            Output
                        </button>
                        <button className="px-2.5 py-1 rounded-md text-xs font-medium text-[#6d6b80] hover:bg-black/[0.04] hover:text-[#16151f]">
                            Agent Log
                        </button>
                        <button className="px-2.5 py-1 rounded-md text-xs font-medium text-[#6d6b80] hover:bg-black/[0.04] hover:text-[#16151f]">
                            Problems
                        </button>
                    </div>

                    <div className="w-px h-3.5 bg-[rgba(22,21,40,0.12)] mx-2" />

                    {/* Shell tabs */}
                    {tabs.map((tab) => (
                        <div
                            key={tab.id}
                            className={`flex items-center gap-1.5 px-2.5 py-1 mr-1 rounded-md text-xs font-mono cursor-pointer group transition-colors ${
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

                    {/* New Tab Buttons */}
                    <div className="ml-auto flex items-center gap-1 text-[#6d6b80]">
                        <button
                            onClick={() => createTab("powershell")}
                            className="p-1 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                            title="New PowerShell"
                        >
                            <Plus size={13} />
                        </button>
                        <button
                            onClick={() => createTab("cmd")}
                            className="px-2 py-0.5 rounded-md hover:bg-black/[0.05] hover:text-[#16151f] text-[10px] font-mono transition-colors"
                            title="New CMD"
                        >
                            CMD
                        </button>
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

            {/* Terminal Container */}
            {tabs.length === 0 ? (
                <div className={`flex-1 min-h-0 flex items-center justify-center text-gray-500 ${hideHeader ? '' : ''}`}>
                    <div className="text-center">
                        <TerminalIcon size={32} className="mx-auto mb-2 opacity-40" />
                        <p className="text-sm">No terminals open</p>
                        <button
                            onClick={() => createTab("powershell")}
                            className="mt-2 px-3 py-1 bg-white/5 rounded text-gray-200 text-sm hover:bg-white/10"
                        >
                            New Terminal
                        </button>
                    </div>
                </div>
            ) : (
                <div ref={containerRef} className="flex-1 min-h-0 w-full" />
            )}
        </div>
    );
}
