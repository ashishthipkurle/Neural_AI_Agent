import React, { Suspense } from 'react';
import type { ProblemItem, OutputLogItem, DebugConsoleEntry } from './TerminalPanel';
import type { TimelineEntry } from './codeAgentTypes';
import type { CodeProjectPage } from './ProjectPagesTabBar';
import type { ThemeMode } from '../../theme/tokens';

const TerminalPanel = React.lazy(() => import('./TerminalPanel'));

export interface EditorBottomPanelProps {
    terminalOpen: boolean;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    terminalHeight: number;
    terminalMaximized: boolean;
    setTerminalMaximized: React.Dispatch<React.SetStateAction<boolean>>;
    isDraggingTerminal: boolean;
    handleMouseDownTerminal: (e: React.MouseEvent) => void;
    activeProjectPageId: string;
    projectPages: CodeProjectPage[];
    rootPath: string | null;
    themeMode: ThemeMode;
    onOpenSearchMatch: (filePath: string, line: number, col?: number) => void;
    problems: ProblemItem[];
    outputLogs: OutputLogItem[];
    timeline: TimelineEntry[];
    debugConsoleLogs: DebugConsoleEntry[];
    debugStatus: string;
    onDebugEvaluate: (expr: string) => Promise<void> | void;
    onClearDebugLogs: () => void;
    requestedTerminalView: { view: 'problems' | 'output' | 'agent' | 'terminal' | 'ports' | 'debug'; nonce: number } | null;
    onTerminalOutput: (text: string) => void;
}

export const EditorBottomPanel: React.FC<EditorBottomPanelProps> = React.memo(({
    terminalOpen,
    setTerminalOpen,
    terminalHeight,
    terminalMaximized,
    setTerminalMaximized,
    isDraggingTerminal,
    handleMouseDownTerminal,
    activeProjectPageId,
    projectPages,
    rootPath,
    themeMode,
    onOpenSearchMatch,
    problems,
    outputLogs,
    timeline,
    debugConsoleLogs,
    debugStatus,
    onDebugEvaluate,
    onClearDebugLogs,
    requestedTerminalView,
    onTerminalOutput,
}) => {
    const activeCwd = (projectPages.find(p => p.id === activeProjectPageId)?.path || rootPath) || undefined;

    return (
        <div
            style={{
                height: terminalOpen
                    ? (terminalMaximized ? 'calc(100% - 42px)' : `${terminalHeight}px`)
                    : '38px'
            }}
            className={`transition-[height] duration-100 ease-out border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] ${terminalOpen ? 'overflow-visible' : 'overflow-hidden'} shrink-0 relative z-20`}
        >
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
            <Suspense fallback={<div className="h-[38px] bg-black/[0.02] dark:bg-white/[0.02]" />}>
                <TerminalPanel
                    isOpen={terminalOpen}
                    onToggle={() => {
                        setTerminalOpen(prev => {
                            if (prev) setTerminalMaximized(false);
                            return !prev;
                        });
                    }}
                    projectId={activeProjectPageId || projectPages[0]?.id || 'default'}
                    cwd={activeCwd}
                    fallbackCwd={'D:\\All Projects'}
                    workspaceReady={rootPath !== null && !!activeProjectPageId}
                    isMaximized={terminalMaximized}
                    themeMode={themeMode}
                    onToggleMaximize={() => {
                        setTerminalOpen(true);
                        setTerminalMaximized(prev => !prev);
                    }}
                    hideHeader={false}
                    onOpenFile={(filePath, line, col) => onOpenSearchMatch(filePath, line || 1, col)}
                    problems={problems}
                    outputLogs={outputLogs}
                    agentLogs={timeline.map(t => ({ id: t.id, role: t.role, content: t.content || '', timestamp: t.timestamp }))}
                    debugLogs={debugConsoleLogs}
                    debugActive={debugStatus === 'starting' || debugStatus === 'running' || debugStatus === 'paused'}
                    onDebugEvaluate={async (expr) => { await onDebugEvaluate(expr); }}
                    onClearDebugLogs={onClearDebugLogs}
                    requestedView={requestedTerminalView}
                    onTerminalOutput={onTerminalOutput}
                />
            </Suspense>
        </div>
    );
});
EditorBottomPanel.displayName = 'EditorBottomPanel';
