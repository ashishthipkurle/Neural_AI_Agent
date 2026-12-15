import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import { api } from '../../lib/api';
import type { DebugConsoleEntry } from './TerminalPanel';
import type {
    DebugLaunchConfig,
    DebugStackFrame,
    DiscoveredTestCase,
    DiscoveredTestSuite,
    TestRunResult,
} from '../../types/electron';
import { normalizePathKey, type OpenFile } from './sessionPersistence';
import { isSamePath, resolveRootForFile } from './workspaceTreeHelpers';

export interface DebugAndTestControllerParams {
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    activeFile: string | null;
    workspaceRoots: string[];
    rootPath: string | null;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    onGoToFileRef: React.MutableRefObject<((filePath: string, line: number, column?: number) => Promise<void>) | null>;
    executeAgentPromptRef: React.MutableRefObject<((promptText: string, options?: any) => Promise<void>) | null>;
    onOpenFileRef: React.MutableRefObject<((node: { name: string; path: string; type?: 'file' | 'folder' }) => Promise<void>) | null>;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setRequestedTerminalView: React.Dispatch<
        React.SetStateAction<{ view: 'problems' | 'output' | 'agent' | 'terminal' | 'ports' | 'debug'; nonce: number } | null>
    >;
    setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
    setActiveSidebarTab: React.Dispatch<
        React.SetStateAction<'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions'>
    >;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useDebugAndTestController({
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
}: DebugAndTestControllerParams) {
    const [breakpoints, setBreakpoints] = useState<Array<{ filePath: string; line: number; enabled: boolean }>>([]);
    const [debugStatus, setDebugStatus] = useState<'idle' | 'starting' | 'running' | 'paused' | 'stopped'>('idle');
    const [debugConfigs, setDebugConfigs] = useState<DebugLaunchConfig[]>([]);
    const [selectedDebugConfigId, setSelectedDebugConfigId] = useState<string>('');
    const [debugStackFrames, setDebugStackFrames] = useState<DebugStackFrame[]>([]);
    const [activeDebugFrameId, setActiveDebugFrameId] = useState<number | null>(null);
    const [debugStoppedLoc, setDebugStoppedLoc] = useState<{ filePath: string; line: number } | null>(null);
    const [debugConsoleLogs, setDebugConsoleLogs] = useState<DebugConsoleEntry[]>([]);

    const [testSuites, setTestSuites] = useState<DiscoveredTestSuite[]>([]);
    const [testResultsById, setTestResultsById] = useState<Record<string, TestRunResult>>({});
    const [testRunning, setTestRunning] = useState<boolean>(false);
    const [testDiscovering, setTestDiscovering] = useState<boolean>(false);
    const [testOutputLogs, setTestOutputLogs] = useState<string[]>([]);
    const [testRunSummary, setTestRunSummary] = useState<{
        passed: number;
        failed: number;
        skipped: number;
        durationMs: number;
    } | null>(null);

    const breakpointDecorationsRef = useRef<string[]>([]);
    const debugLineDecorationsRef = useRef<string[]>([]);
    const activeTestRunIdRef = useRef<string | null>(null);
    const pendingTestQueueRef = useRef<
        Array<{
            rootPath: string;
            framework?: DiscoveredTestSuite['framework'];
            testIds?: string[];
        }>
    >([]);
    const testRunTotalBatchesRef = useRef<number>(1);

    useEffect(() => {
        if (!editorRef.current || !activeFile) return;
        const fileBps = breakpoints.filter((b) => isSamePath(b.filePath, activeFile) && b.enabled);
        const newDecorations = fileBps.map((b) => ({
            range: new monaco.Range(b.line, 1, b.line, 1),
            options: {
                isWholeLine: false,
                glyphMarginClassName: 'neural-breakpoint-glyph',
                glyphMarginHoverMessage: { value: `Breakpoint on line ${b.line}` },
            },
        }));
        breakpointDecorationsRef.current = editorRef.current.deltaDecorations(
            breakpointDecorationsRef.current,
            newDecorations
        );
    }, [breakpoints, activeFile, editorRef]);

    useEffect(() => {
        if (!editorRef.current) return;
        if (!debugStoppedLoc || !activeFile || !isSamePath(debugStoppedLoc.filePath, activeFile)) {
            debugLineDecorationsRef.current = editorRef.current.deltaDecorations(debugLineDecorationsRef.current, []);
            return;
        }
        debugLineDecorationsRef.current = editorRef.current.deltaDecorations(debugLineDecorationsRef.current, [
            {
                range: new monaco.Range(debugStoppedLoc.line, 1, debugStoppedLoc.line, 1),
                options: {
                    isWholeLine: true,
                    className: 'neural-debug-current-line',
                    glyphMarginClassName: 'neural-debug-current-glyph',
                },
            },
        ]);
    }, [debugStoppedLoc, activeFile, editorRef]);

    const handleToggleBreakpoint = useCallback((filePath: string, line: number) => {
        setBreakpoints((prev) => {
            const exists = prev.find((b) => isSamePath(b.filePath, filePath) && b.line === line);
            const next = exists
                ? prev.filter((b) => !(isSamePath(b.filePath, filePath) && b.line === line))
                : [...prev, { filePath, line, enabled: true }];
            const linesForFile = next.filter((b) => isSamePath(b.filePath, filePath) && b.enabled).map((b) => b.line);
            void api.debug?.setBreakpoints?.({ filePath, lines: linesForFile });
            return next;
        });
    }, []);

    const handleToggleBreakpointEnabled = useCallback((filePath: string, line: number) => {
        setBreakpoints((prev) => {
            const next = prev.map((b) =>
                isSamePath(b.filePath, filePath) && b.line === line ? { ...b, enabled: !b.enabled } : b
            );
            const linesForFile = next.filter((b) => isSamePath(b.filePath, filePath) && b.enabled).map((b) => b.line);
            void api.debug?.setBreakpoints?.({ filePath, lines: linesForFile });
            return next;
        });
    }, []);

    const handleRemoveBreakpoint = useCallback((filePath: string, line: number) => {
        setBreakpoints((prev) => {
            const next = prev.filter((b) => !(isSamePath(b.filePath, filePath) && b.line === line));
            const linesForFile = next.filter((b) => isSamePath(b.filePath, filePath) && b.enabled).map((b) => b.line);
            void api.debug?.setBreakpoints?.({ filePath, lines: linesForFile });
            return next;
        });
    }, []);

    const handleClearBreakpoints = useCallback(() => {
        setBreakpoints((prev) => {
            const files = Array.from(new Set(prev.map((b) => b.filePath)));
            files.forEach((fp) => {
                void api.debug?.setBreakpoints?.({ filePath: fp, lines: [] });
            });
            return [];
        });
    }, []);

    const appendDebugLog = useCallback((category: string, text: string) => {
        setDebugConsoleLogs((prev) => [
            ...prev.slice(-400),
            { id: `dbg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, category, text, timestamp: Date.now() },
        ]);
    }, []);

    const refreshDebugConfigs = useCallback(async () => {
        if (!api.debug?.detectConfigs) return;
        const roots = workspaceRoots;
        try {
            const detectedRaw = await api.debug.detectConfigs({ roots, activeFile });
            const detected = Array.isArray(detectedRaw) ? detectedRaw : [];
            setDebugConfigs(detected);
            setSelectedDebugConfigId((prev) => (prev && detected.some((c) => c.id === prev) ? prev : detected[0]?.id || ''));
        } catch {
            // ignore
        }
    }, [workspaceRoots, activeFile]);

    useEffect(() => {
        void refreshDebugConfigs();
    }, [refreshDebugConfigs]);

    useEffect(() => {
        if (!api.debug?.onEvent) return;
        const unsub = api.debug.onEvent((ev: any) => {
            if (!ev) return;
            if (ev.type === 'started') {
                setDebugStatus('starting');
                setDebugStoppedLoc(null);
                setDebugStackFrames([]);
                setActiveDebugFrameId(null);
                appendDebugLog('console', `Started debug session: ${ev.config?.name || 'program'}`);
            } else if (ev.type === 'output') {
                if (ev.output) appendDebugLog(ev.category || 'stdout', String(ev.output));
            } else if (ev.type === 'stopped') {
                setDebugStatus('paused');
                const frames: DebugStackFrame[] = Array.isArray(ev.frames) ? ev.frames : [];
                setDebugStackFrames(frames);
                if (frames.length > 0) {
                    const top = frames[0];
                    setActiveDebugFrameId(top.id);
                    if (top.filePath) {
                        setDebugStoppedLoc({ filePath: top.filePath, line: top.line });
                        void onGoToFileRef.current?.(top.filePath, top.line, top.column);
                    }
                }
            } else if (ev.type === 'continued') {
                setDebugStatus('running');
                setDebugStoppedLoc(null);
            } else if (ev.type === 'exited') {
                appendDebugLog('console', `Process exited with code ${ev.exitCode ?? 0}`);
            } else if (ev.type === 'terminated') {
                setDebugStatus('idle');
                setDebugStoppedLoc(null);
                setDebugStackFrames([]);
                setActiveDebugFrameId(null);
                appendDebugLog('console', 'Debug session terminated.');
            }
        });
        return () => unsub();
    }, [appendDebugLog, onGoToFileRef]);

    const buildGroupedBreakpoints = useCallback(() => {
        const grouped = new Map<string, number[]>();
        for (const bp of breakpoints) {
            if (!bp.enabled) continue;
            const list = grouped.get(bp.filePath) || [];
            list.push(bp.line);
            grouped.set(bp.filePath, list);
        }
        return Array.from(grouped.entries()).map(([filePath, lines]) => ({ filePath, lines }));
    }, [breakpoints]);

    const handleStartDebug = useCallback(
        async (configOverride?: DebugLaunchConfig) => {
            if (!api.debug?.start) return;
            const currentOpen = activeFile ? openFilesRef.current.find((f) => isSamePath(f.path, activeFile)) : undefined;
            if (currentOpen?.modified && currentOpen.path && !currentOpen.path.startsWith('unsaved/')) {
                await window.electronAPI?.fs?.writeFile?.(currentOpen.path, currentOpen.content).catch(() => {});
            }
            const cfg = configOverride || debugConfigs.find((c) => c.id === selectedDebugConfigId) || debugConfigs[0];
            if (!cfg) {
                appendDebugLog('error', 'No runnable Python or Node.js launch configuration found.');
                setTerminalOpen(true);
                setRequestedTerminalView({ view: 'debug', nonce: Date.now() });
                return;
            }
            setDebugConsoleLogs([]);
            setTerminalOpen(true);
            setRequestedTerminalView({ view: 'debug', nonce: Date.now() });
            setShowSidebar(true);
            setActiveSidebarTab('debug');
            const res = await api.debug.start({ config: cfg, breakpoints: buildGroupedBreakpoints() });
            if (!res.ok && res.error) {
                appendDebugLog('error', res.error);
            }
        },
        [
            activeFile,
            openFilesRef,
            debugConfigs,
            selectedDebugConfigId,
            buildGroupedBreakpoints,
            appendDebugLog,
            setTerminalOpen,
            setRequestedTerminalView,
            setShowSidebar,
            setActiveSidebarTab,
        ]
    );

    const handleStopDebug = useCallback(async () => {
        await api.debug?.stop?.();
    }, []);

    const handleRestartDebug = useCallback(async () => {
        await api.debug?.restart?.(buildGroupedBreakpoints());
    }, [buildGroupedBreakpoints]);

    const handleContinueDebug = useCallback(async () => {
        await api.debug?.continue?.();
    }, []);

    const handlePauseDebug = useCallback(async () => {
        await api.debug?.pause?.();
    }, []);

    const handleStepOver = useCallback(async () => {
        await api.debug?.next?.();
    }, []);

    const handleStepInto = useCallback(async () => {
        await api.debug?.stepIn?.();
    }, []);

    const handleStepOut = useCallback(async () => {
        await api.debug?.stepOut?.();
    }, []);

    const handleSelectDebugFrame = useCallback(
        (frame: DebugStackFrame) => {
            setActiveDebugFrameId(frame.id);
            if (frame.filePath) {
                setDebugStoppedLoc({ filePath: frame.filePath, line: frame.line });
                void onGoToFileRef.current?.(frame.filePath, frame.line, frame.column);
            }
        },
        [onGoToFileRef]
    );

    const handleDebugEvaluate = useCallback(
        async (expression: string) => {
            appendDebugLog('input', expression);
            if (!api.debug?.evaluate) return;
            try {
                const res = await api.debug.evaluate({
                    expression,
                    frameId: activeDebugFrameId ?? undefined,
                    context: 'repl',
                });
                appendDebugLog('result', res.result);
            } catch (err: any) {
                appendDebugLog('error', err?.message || 'Evaluation failed');
            }
        },
        [activeDebugFrameId, appendDebugLog]
    );

    const handleOpenLaunchJson = useCallback(async () => {
        const targetRoot = resolveRootForFile(activeFile, workspaceRoots, rootPath);
        if (!targetRoot || !window.electronAPI?.fs) return;
        const sep = targetRoot.includes('\\') ? '\\' : '/';
        const vsDir = `${targetRoot}${sep}.vscode`;
        const launchFile = `${vsDir}${sep}launch.json`;
        try {
            const exists = await window.electronAPI.fs.exists(launchFile);
            if (!exists) {
                await window.electronAPI.fs.createFolder(vsDir).catch(() => {});
                const template = JSON.stringify(
                    {
                        version: '0.2.0',
                        configurations: [
                            {
                                name: 'Python: Current File',
                                type: 'python',
                                request: 'launch',
                                program: '${file}',
                                cwd: '${workspaceFolder}',
                            },
                            {
                                name: 'Node.js: Current File',
                                type: 'node',
                                request: 'launch',
                                program: '${file}',
                                cwd: '${workspaceFolder}',
                            },
                        ],
                    },
                    null,
                    4
                );
                await window.electronAPI.fs.createFile(launchFile, template);
            }
            await onOpenFileRef.current?.({ name: 'launch.json', path: launchFile, type: 'file' });
            void refreshDebugConfigs();
        } catch (err) {
            console.warn('Failed to open launch.json:', err);
        }
    }, [activeFile, workspaceRoots, rootPath, onOpenFileRef, refreshDebugConfigs]);

    useEffect(() => {
        const onDebugKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'F5' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                if (debugStatus === 'paused') {
                    e.preventDefault();
                    void handleContinueDebug();
                } else if (debugStatus === 'idle' || debugStatus === 'stopped') {
                    if (debugConfigs.length > 0) {
                        e.preventDefault();
                        void handleStartDebug();
                    }
                }
            } else if (e.key === 'F5' && e.shiftKey) {
                if (debugStatus !== 'idle' && debugStatus !== 'stopped') {
                    e.preventDefault();
                    void handleStopDebug();
                }
            } else if (e.key === 'F9' && !e.shiftKey && !e.ctrlKey) {
                const line = editorRef.current?.getPosition()?.lineNumber;
                if (line && activeFile) {
                    e.preventDefault();
                    handleToggleBreakpoint(activeFile, line);
                }
            } else if (e.key === 'F10' && debugStatus === 'paused') {
                e.preventDefault();
                void handleStepOver();
            } else if (e.key === 'F11' && !e.shiftKey && debugStatus === 'paused') {
                e.preventDefault();
                void handleStepInto();
            } else if (e.key === 'F11' && e.shiftKey && debugStatus === 'paused') {
                e.preventDefault();
                void handleStepOut();
            }
        };
        window.addEventListener('keydown', onDebugKeyDown);
        return () => window.removeEventListener('keydown', onDebugKeyDown);
    }, [
        debugStatus,
        debugConfigs.length,
        activeFile,
        editorRef,
        handleToggleBreakpoint,
        handleContinueDebug,
        handleStartDebug,
        handleStopDebug,
        handleStepOver,
        handleStepInto,
        handleStepOut,
    ]);

    const discoverTests = useCallback(
        async (rootsOverride?: string[]) => {
            const roots = rootsOverride ?? workspaceRoots;
            if (!api.testing?.discover || roots.length === 0) {
                setTestSuites([]);
                return;
            }
            setTestDiscovering(true);
            try {
                const res = await api.testing.discover(roots);
                setTestSuites(Array.isArray(res?.suites) ? res.suites : []);
            } catch (err) {
                console.warn('[testing] Discovery failed:', err);
            } finally {
                setTestDiscovering(false);
            }
        },
        [workspaceRoots]
    );

    useEffect(() => {
        void discoverTests();
    }, [discoverTests]);

    useEffect(() => {
        if (!api.testing?.onEvent) return;
        const unsub = api.testing.onEvent((ev: any) => {
            if (!ev) return;
            if (ev.type === 'run-started') {
                activeTestRunIdRef.current = ev.runId || null;
                setTestRunning(true);
                if (Array.isArray(ev.testIds) && ev.testIds.length > 0) {
                    setTestResultsById((prev) => {
                        const next = { ...prev };
                        for (const id of ev.testIds) {
                            next[id] = {
                                ...(next[id] || { filePath: ev.filePath || '', name: '' }),
                                testId: id,
                                status: 'running',
                                message: undefined,
                            };
                        }
                        return next;
                    });
                }
            } else if (ev.type === 'test-result' && ev.result) {
                const res: TestRunResult = ev.result;
                setTestResultsById((prev) => ({
                    ...prev,
                    [res.testId]: res,
                }));
            } else if (ev.type === 'output' && ev.text) {
                setTestOutputLogs((prev) => [...prev.slice(-800), String(ev.text)]);
            } else if (ev.type === 'run-finished') {
                const summary = ev.summary;
                if (summary) {
                    const isBatch = testRunTotalBatchesRef.current > 1;
                    setTestRunSummary((prev) =>
                        isBatch && prev
                            ? {
                                  passed: prev.passed + (summary.passed || 0),
                                  failed: prev.failed + (summary.failed || 0),
                                  skipped: prev.skipped + (summary.skipped || 0),
                                  durationMs: prev.durationMs + (summary.durationMs || 0),
                              }
                            : {
                                  passed: summary.passed || 0,
                                  failed: summary.failed || 0,
                                  skipped: summary.skipped || 0,
                                  durationMs: summary.durationMs || 0,
                              }
                    );
                }

                setTestResultsById((prev) => {
                    let changed = false;
                    const next = { ...prev };
                    for (const [id, r] of Object.entries(next)) {
                        if (r.status === 'running' && (!ev.testIds || ev.testIds.includes(id))) {
                            next[id] = {
                                ...r,
                                status: summary?.error ? 'error' : 'idle',
                                ...(summary?.error ? { message: summary.error } : {}),
                            };
                            changed = true;
                        }
                    }
                    return changed ? next : prev;
                });

                if (pendingTestQueueRef.current.length > 0 && api.testing?.run) {
                    const nextJob = pendingTestQueueRef.current.shift()!;
                    void api.testing
                        .run(nextJob)
                        .then((r) => {
                            if (!r?.ok) {
                                pendingTestQueueRef.current = [];
                                activeTestRunIdRef.current = null;
                                setTestRunning(false);
                            }
                        })
                        .catch(() => {
                            pendingTestQueueRef.current = [];
                            activeTestRunIdRef.current = null;
                            setTestRunning(false);
                        });
                } else {
                    activeTestRunIdRef.current = null;
                    setTestRunning(false);
                }
            }
        });
        return () => unsub();
    }, []);

    const markTestsRunning = useCallback((tests: DiscoveredTestCase[]) => {
        if (tests.length === 0) return;
        setTestResultsById((prev) => {
            const next = { ...prev };
            for (const t of tests) {
                next[t.id] = {
                    testId: t.id,
                    filePath: t.filePath,
                    line: t.line,
                    name: t.name,
                    fullName: t.fullName,
                    status: 'running',
                };
            }
            return next;
        });
    }, []);

    const handleRunAllTests = useCallback(
        async (targetRoot?: string) => {
            if (!api.testing?.run) return;
            const roots = targetRoot ? [targetRoot] : workspaceRoots;
            if (roots.length === 0) return;

            const batchMap = new Map<
                string,
                { rootPath: string; framework?: DiscoveredTestSuite['framework']; testIds: string[] }
            >();
            const matchingSuites = testSuites.filter((s) => roots.some((r) => isSamePath(r, s.rootPath)));
            for (const s of matchingSuites) {
                const key = `${normalizePathKey(s.rootPath)}::${s.framework}`;
                const existing = batchMap.get(key) || { rootPath: s.rootPath, framework: s.framework, testIds: [] };
                for (const t of s.tests) existing.testIds.push(t.id);
                batchMap.set(key, existing);
            }
            const batches =
                batchMap.size > 0
                    ? Array.from(batchMap.values())
                    : roots.map((r) => ({ rootPath: r, framework: undefined, testIds: [] as string[] }));

            setTestOutputLogs([]);
            setTestRunSummary(null);
            markTestsRunning(matchingSuites.flatMap((s) => s.tests));

            testRunTotalBatchesRef.current = batches.length;
            pendingTestQueueRef.current = batches.slice(1);
            setTestRunning(true);
            const res = await api.testing.run(batches[0]);
            if (!res?.ok) {
                pendingTestQueueRef.current = [];
                setTestRunning(false);
            }
        },
        [workspaceRoots, testSuites, markTestsRunning]
    );

    const handleRunTestSuite = useCallback(
        async (suite: DiscoveredTestSuite) => {
            if (!api.testing?.run) return;
            setTestOutputLogs([]);
            setTestRunSummary(null);
            markTestsRunning(suite.tests);
            testRunTotalBatchesRef.current = 1;
            pendingTestQueueRef.current = [];
            setTestRunning(true);
            const res = await api.testing.run({
                rootPath: suite.rootPath,
                framework: suite.framework,
                filePath: suite.filePath,
                testIds: suite.tests.map((t) => t.id),
            });
            if (!res?.ok) setTestRunning(false);
        },
        [markTestsRunning]
    );

    const handleRunSingleTest = useCallback(
        async (test: DiscoveredTestCase) => {
            if (!api.testing?.run) return;
            setTestOutputLogs([]);
            setTestRunSummary(null);
            markTestsRunning([test]);
            testRunTotalBatchesRef.current = 1;
            pendingTestQueueRef.current = [];
            setTestRunning(true);
            const res = await api.testing.run({
                rootPath: test.rootPath,
                framework: test.framework,
                filePath: test.filePath,
                testName: test.name,
                fullName: test.fullName,
                testIds: [test.id],
            });
            if (!res?.ok) setTestRunning(false);
        },
        [markTestsRunning]
    );

    const handleStopTests = useCallback(async () => {
        pendingTestQueueRef.current = [];
        const rid = activeTestRunIdRef.current || undefined;
        await api.testing?.stop?.(rid);
        activeTestRunIdRef.current = null;
        setTestRunning(false);
        setTestResultsById((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const [id, r] of Object.entries(next)) {
                if (r.status === 'running') {
                    next[id] = { ...r, status: 'idle' };
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, []);

    const handleDebugTest = useCallback(
        async (test: DiscoveredTestCase) => {
            if (test.framework === 'pytest') {
                await handleStartDebug({
                    id: `debug-test:${test.id}`,
                    name: `Debug: ${test.name}`,
                    type: 'python',
                    request: 'launch',
                    program: '',
                    module: 'pytest',
                    args: [`${test.filePath}::${test.fullName}`, '-s'],
                    cwd: test.rootPath,
                    justMyCode: true,
                    source: 'auto',
                });
                return;
            }

            if (test.framework === 'vitest' || test.framework === 'jest') {
                const relCandidates =
                    test.framework === 'vitest'
                        ? ['node_modules/vitest/vitest.mjs']
                        : ['node_modules/jest/bin/jest.js', 'node_modules/jest-cli/bin/jest.js'];
                let resolvedRunner: string | null = null;
                let probeDir = test.rootPath;
                for (let depth = 0; depth < 4 && probeDir && !resolvedRunner; depth++) {
                    const sep = probeDir.includes('\\') ? '\\' : '/';
                    for (const rel of relCandidates) {
                        const candidate = `${probeDir.replace(/[\\/]+$/, '')}${sep}${rel.replace(/\//g, sep)}`;
                        if (await window.electronAPI?.fs?.exists?.(candidate).catch(() => false)) {
                            resolvedRunner = candidate;
                            break;
                        }
                    }
                    const lastSep = Math.max(probeDir.lastIndexOf('\\'), probeDir.lastIndexOf('/'));
                    if (lastSep <= 2) break;
                    probeDir = probeDir.slice(0, lastSep);
                }
                if (!resolvedRunner) {
                    appendDebugLog(
                        'error',
                        `Could not locate local ${test.framework} binary in node_modules to attach Node debugger.`
                    );
                    setTerminalOpen(true);
                    setRequestedTerminalView({ view: 'debug', nonce: Date.now() });
                    return;
                }
                await handleStartDebug({
                    id: `debug-test:${test.id}`,
                    name: `Debug: ${test.name}`,
                    type: 'node',
                    request: 'launch',
                    program: resolvedRunner,
                    args:
                        test.framework === 'vitest'
                            ? ['run', test.filePath, '-t', test.fullName || test.name]
                            : [test.filePath, '-t', test.fullName || test.name],
                    cwd: test.rootPath,
                    source: 'auto',
                });
            }
        },
        [handleStartDebug, appendDebugLog, setTerminalOpen, setRequestedTerminalView]
    );

    const handleAskAgentToFixTest = useCallback(
        (test: DiscoveredTestCase, errorMessage: string) => {
            setShowAgent(true);
            void onGoToFileRef.current?.(test.filePath, test.line, 1);
            const prompt = [
                `Fix the failing ${test.framework} test \`${test.fullName}\` in \`${test.filePath}:${test.line}\`.`,
                errorMessage ? `\nFailure output:\n\`\`\`\n${errorMessage.slice(0, 3000)}\n\`\`\`` : '',
            ]
                .filter(Boolean)
                .join('\n');
            void executeAgentPromptRef.current?.(prompt);
        },
        [setShowAgent, onGoToFileRef, executeAgentPromptRef]
    );

    const testFailCount = useMemo(() => {
        let count = 0;
        for (const res of Object.values(testResultsById)) {
            if (res.status === 'failed' || res.status === 'error') count++;
        }
        return count;
    }, [testResultsById]);

    return {
        breakpoints,
        setBreakpoints,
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
    };
}
