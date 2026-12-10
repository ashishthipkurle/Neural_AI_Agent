import React, { useMemo, useState } from 'react';
import {
    Play,
    Square,
    RefreshCw,
    CheckCircle2,
    XCircle,
    Circle,
    MinusCircle,
    Loader2,
    ChevronDown,
    ChevronRight,
    Search,
    Bug,
    FlaskConical,
    Terminal,
    Sparkles,
    X,
} from 'lucide-react';
import type {
    DiscoveredTestCase,
    DiscoveredTestSuite,
    TestFrameworkId,
    TestRunResult,
    TestStatus,
} from '../../types/electron';

export interface TestingSidebarProps {
    workspaceRoots: string[];
    suites: DiscoveredTestSuite[];
    resultsById: Record<string, TestRunResult>;
    isRunning: boolean;
    discovering: boolean;
    outputLogs: string[];
    runSummary: {
        passed: number;
        failed: number;
        skipped: number;
        durationMs: number;
    } | null;
    onRefresh: () => void;
    onRunAll: (rootPath?: string) => void;
    onRunSuite: (suite: DiscoveredTestSuite) => void;
    onRunTest: (test: DiscoveredTestCase) => void;
    onDebugTest?: (test: DiscoveredTestCase) => void;
    onStop: () => void;
    onClearOutput: () => void;
    onJumpToTest: (filePath: string, line: number) => void;
    onAskAgentToFix?: (test: DiscoveredTestCase, errorMessage: string) => void;
    onClose?: () => void;
}

const FRAMEWORK_COLORS: Record<TestFrameworkId, string> = {
    pytest: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25',
    vitest: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
    jest: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
    mocha: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
    cargo: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/25',
    go: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/25',
    node: 'bg-lime-500/15 text-lime-700 dark:text-lime-300 border-lime-500/25',
};

function StatusIcon({ status }: { status: TestStatus }) {
    if (status === 'running') {
        return <Loader2 size={13} className="text-[#7c5cff] animate-spin shrink-0" />;
    }
    if (status === 'passed') {
        return <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />;
    }
    if (status === 'failed' || status === 'error') {
        return <XCircle size={13} className="text-rose-500 shrink-0" />;
    }
    if (status === 'skipped') {
        return <MinusCircle size={13} className="text-amber-500 shrink-0" />;
    }
    return <Circle size={12} className="text-[#9a97b0] dark:text-[#6c6984] shrink-0" />;
}

export const TestingSidebar: React.FC<TestingSidebarProps> = ({
    workspaceRoots,
    suites,
    resultsById,
    isRunning,
    discovering,
    outputLogs,
    runSummary,
    onRefresh,
    onRunAll,
    onRunSuite,
    onRunTest,
    onDebugTest,
    onStop,
    onClearOutput,
    onJumpToTest,
    onAskAgentToFix,
    onClose,
}) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'failed' | 'passed' | 'skipped'>('all');
    const [collapsedSuites, setCollapsedSuites] = useState<Record<string, boolean>>({});
    const [expandedFailures, setExpandedFailures] = useState<Record<string, boolean>>({});
    const [showOutput, setShowOutput] = useState(false);

    const totals = useMemo(() => {
        let totalTests = 0;
        let passed = 0;
        let failed = 0;
        let skipped = 0;
        for (const s of suites) {
            for (const t of s.tests) {
                totalTests++;
                const r = resultsById[t.id];
                if (r?.status === 'passed') passed++;
                else if (r?.status === 'failed' || r?.status === 'error') failed++;
                else if (r?.status === 'skipped') skipped++;
            }
        }
        return { totalTests, passed, failed, skipped };
    }, [suites, resultsById]);

    const filteredSuites = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return suites
            .map((suite) => {
                const suiteMatches = suite.name.toLowerCase().includes(q);
                const visibleTests = suite.tests.filter((t) => {
                    const st = resultsById[t.id]?.status || 'idle';
                    if (statusFilter === 'failed' && st !== 'failed' && st !== 'error') return false;
                    if (statusFilter === 'passed' && st !== 'passed') return false;
                    if (statusFilter === 'skipped' && st !== 'skipped') return false;
                    if (q && !suiteMatches && !t.name.toLowerCase().includes(q) && !t.fullName.toLowerCase().includes(q)) {
                        return false;
                    }
                    return true;
                });
                return { ...suite, tests: visibleTests };
            })
            .filter((s) => s.tests.length > 0);
    }, [suites, resultsById, searchQuery, statusFilter]);

    const toggleSuite = (id: string) => {
        setCollapsedSuites((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const toggleFailure = (id: string) => {
        setExpandedFailures((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
    };

    const showRootPrefix = workspaceRoots.length > 1;

    return (
        <section
            aria-label="Testing Explorer"
            className="w-full h-full flex flex-col bg-[#fafbfe] dark:bg-[#141320] text-[#16151f] dark:text-[#f3f2f8] select-none overflow-hidden"
        >
            {/* Header */}
            <div className="px-3 py-2.5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                    <FlaskConical size={13} className="text-[#7c5cff] shrink-0" />
                    <span className="text-[11px] font-bold tracking-[0.08em] uppercase text-[#6d6b80] dark:text-[#9a97b0] truncate">
                        Testing
                    </span>
                    {totals.totalTests > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-black/[0.05] dark:bg-white/[0.08] text-[#6d6b80] dark:text-[#b4b0c7]">
                            {totals.totalTests}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    {isRunning ? (
                        <button
                            type="button"
                            onClick={onStop}
                            title="Stop Running Tests"
                            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-[10.5px] font-medium transition-colors"
                        >
                            <Square size={10} fill="currentColor" />
                            <span>Stop</span>
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => onRunAll()}
                            disabled={suites.length === 0 || workspaceRoots.length === 0}
                            title="Run All Tests"
                            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#7c5cff] hover:bg-[#6a48f5] disabled:opacity-40 text-white text-[10.5px] font-medium transition-colors shadow-sm"
                        >
                            <Play size={10} fill="currentColor" />
                            <span>Run All</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={onRefresh}
                        disabled={discovering}
                        title="Refresh Tests"
                        aria-label="Refresh Tests"
                        className="p-1.5 rounded-lg text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors"
                    >
                        <RefreshCw size={12} className={discovering ? 'animate-spin' : ''} />
                    </button>

                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            title="Close Testing Sidebar"
                            aria-label="Close Testing Sidebar"
                            className="p-1.5 rounded-lg text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors"
                        >
                            <X size={12} />
                        </button>
                    )}
                </div>
            </div>

            {/* Search & Status Filters */}
            <div className="px-2.5 py-2 border-b border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] space-y-1.5 shrink-0">
                <div className="relative">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8a879c]" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter tests..."
                        className="w-full pl-7 pr-6 py-1 rounded-lg text-[11px] bg-white dark:bg-[#1b1a2a] border border-[rgba(22,21,40,0.10)] dark:border-white/[0.08] text-[#16151f] dark:text-white placeholder:text-[#9a97b0] outline-none focus:border-[#7c5cff]"
                    />
                    {searchQuery && (
                        <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8a879c] hover:text-[#16151f] dark:hover:text-white"
                        >
                            <X size={11} />
                        </button>
                    )}
                </div>

                <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex items-center gap-1">
                        {(
                            [
                                { id: 'all', label: 'All', count: totals.totalTests },
                                { id: 'failed', label: 'Fail', count: totals.failed },
                                { id: 'passed', label: 'Pass', count: totals.passed },
                                { id: 'skipped', label: 'Skip', count: totals.skipped },
                            ] as const
                        ).map((tab) => {
                            const active = statusFilter === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setStatusFilter(tab.id)}
                                    className={`px-1.5 py-0.5 rounded-md font-medium transition-colors flex items-center gap-1 ${
                                        active
                                            ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#c4b5fd]'
                                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                                    }`}
                                >
                                    <span>{tab.label}</span>
                                    {tab.count > 0 && (
                                        <span className="font-mono opacity-80">{tab.count}</span>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {runSummary && (
                        <span className="font-mono text-[9.5px] text-[#8a879c]">
                            {runSummary.durationMs}ms
                        </span>
                    )}
                </div>
            </div>

            {/* Test Tree */}
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
                {workspaceRoots.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[11.5px] text-[#8a879c] dark:text-[#6c6984]">
                        Open a workspace folder to discover tests (pytest, Vitest, Jest, Mocha, Cargo, Go).
                    </div>
                ) : filteredSuites.length === 0 ? (
                    <div className="px-3 py-8 text-center space-y-1.5">
                        <FlaskConical size={22} className="mx-auto text-[#9a97b0] opacity-60" />
                        <div className="text-[11.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0]">
                            {discovering
                                ? 'Scanning workspace for tests...'
                                : suites.length === 0
                                    ? 'No test files found'
                                    : 'No tests match filter'}
                        </div>
                        {suites.length === 0 && !discovering && (
                            <div className="text-[10.5px] text-[#8a879c] dark:text-[#6c6984]">
                                Supports test_*.py, *.test.ts/js, *_test.go, and Rust #[test].
                            </div>
                        )}
                    </div>
                ) : (
                    filteredSuites.map((suite) => {
                        const isCollapsed = Boolean(collapsedSuites[suite.id]);
                        const suiteRootName = suite.rootPath.split(/[\\/]/).pop() || '';
                        const suitePassed = suite.tests.filter((t) => resultsById[t.id]?.status === 'passed').length;
                        const suiteFailed = suite.tests.filter((t) => {
                            const st = resultsById[t.id]?.status;
                            return st === 'failed' || st === 'error';
                        }).length;

                        return (
                            <div
                                key={suite.id}
                                className="rounded-xl border border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-white/70 dark:bg-white/[0.02] overflow-hidden"
                            >
                                {/* Suite Row */}
                                <div
                                    onClick={() => toggleSuite(suite.id)}
                                    className="group flex items-center justify-between gap-1.5 px-2 py-1.5 bg-black/[0.02] dark:bg-white/[0.02] hover:bg-black/[0.04] dark:hover:bg-white/[0.04] cursor-pointer"
                                >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        {isCollapsed ? (
                                            <ChevronRight size={12} className="text-[#6d6b80] shrink-0" />
                                        ) : (
                                            <ChevronDown size={12} className="text-[#6d6b80] shrink-0" />
                                        )}
                                        <span
                                            className={`px-1 py-0.2 rounded border text-[9px] font-mono uppercase shrink-0 ${
                                                FRAMEWORK_COLORS[suite.framework] || FRAMEWORK_COLORS.vitest
                                            }`}
                                        >
                                            {suite.framework}
                                        </span>
                                        <div className="min-w-0 flex flex-col">
                                            <span
                                                className="text-[11px] font-medium truncate text-[#16151f] dark:text-[#f3f2f8]"
                                                title={suite.filePath}
                                            >
                                                {showRootPrefix ? `[${suiteRootName}] ` : ''}
                                                {suite.name}
                                            </span>
                                        </div>
                                    </div>

                                    <div
                                        className="flex items-center gap-1 shrink-0"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        {suiteFailed > 0 && (
                                            <span className="px-1 rounded text-[9.5px] font-mono bg-rose-500/15 text-rose-600 dark:text-rose-400">
                                                {suiteFailed}
                                            </span>
                                        )}
                                        {suitePassed > 0 && suiteFailed === 0 && (
                                            <span className="px-1 rounded text-[9.5px] font-mono bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                                {suitePassed}
                                            </span>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => onRunSuite(suite)}
                                            disabled={isRunning}
                                            title="Run Test File"
                                            className="opacity-70 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/10 text-[#5838d6] dark:text-[#a78bfa] disabled:opacity-30"
                                        >
                                            <Play size={11} fill="currentColor" />
                                        </button>
                                    </div>
                                </div>

                                {/* Test Case Rows */}
                                {!isCollapsed && (
                                    <div className="divide-y divide-[rgba(22,21,40,0.04)] dark:divide-white/[0.04]">
                                        {suite.tests.map((test) => {
                                            const res = resultsById[test.id];
                                            const status: TestStatus = res?.status || 'idle';
                                            const hasError = (status === 'failed' || status === 'error') && Boolean(res?.message);
                                            const failureOpen = expandedFailures[test.id] ?? true;

                                            return (
                                                <div key={test.id}>
                                                    <div
                                                        onClick={() => onJumpToTest(test.filePath, test.line)}
                                                        className="group flex items-center justify-between gap-1.5 pl-5 pr-2 py-1 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer"
                                                    >
                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                            <StatusIcon status={status} />
                                                            <div className="min-w-0 flex items-baseline gap-1.5">
                                                                <span
                                                                    className={`text-[11px] truncate ${
                                                                        status === 'failed' || status === 'error'
                                                                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                                                                            : 'text-[#16151f] dark:text-[#e2e0ee]'
                                                                    }`}
                                                                    title={test.fullName}
                                                                >
                                                                    {test.suiteName ? `${test.suiteName} › ` : ''}
                                                                    {test.name}
                                                                </span>
                                                                <span className="text-[9.5px] font-mono text-[#8a879c] shrink-0">
                                                                    :{test.line}
                                                                </span>
                                                            </div>
                                                        </div>

                                                        <div
                                                            className="flex items-center gap-0.5 shrink-0"
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            {typeof res?.durationMs === 'number' && (
                                                                <span className="text-[9.5px] font-mono text-[#8a879c] mr-1">
                                                                    {res.durationMs}ms
                                                                </span>
                                                            )}
                                                            {hasError && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleFailure(test.id)}
                                                                    title="Toggle Failure Details"
                                                                    className="p-1 rounded hover:bg-rose-500/10 text-rose-500"
                                                                >
                                                                    {failureOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => onRunTest(test)}
                                                                disabled={isRunning}
                                                                title="Run Test"
                                                                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/10 text-[#5838d6] dark:text-[#a78bfa] disabled:opacity-30"
                                                            >
                                                                <Play size={10} fill="currentColor" />
                                                            </button>
                                                            {onDebugTest && (test.framework === 'pytest' || test.framework === 'vitest' || test.framework === 'jest') && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onDebugTest(test)}
                                                                    disabled={isRunning}
                                                                    title="Debug Test"
                                                                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/10 text-[#6d6b80] dark:text-[#b4b0c7] disabled:opacity-30"
                                                                >
                                                                    <Bug size={10} />
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {hasError && failureOpen && (
                                                        <div className="mx-2 mb-1.5 p-2 rounded-lg bg-rose-500/[0.08] border border-rose-500/20 text-[10.5px] font-mono text-rose-700 dark:text-rose-300 space-y-1.5">
                                                            <pre className="whitespace-pre-wrap break-words max-h-[140px] overflow-y-auto leading-snug">
                                                                {res!.message}
                                                            </pre>
                                                            {onAskAgentToFix && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onAskAgentToFix(test, res!.message || '')}
                                                                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#7c5cff]/15 hover:bg-[#7c5cff]/25 text-[#5838d6] dark:text-[#c4b5fd] text-[10px] font-sans font-medium transition-colors"
                                                                >
                                                                    <Sparkles size={10} />
                                                                    <span>Ask AI to Fix</span>
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>

            {/* Collapsible Test Output Drawer */}
            <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] shrink-0 bg-white/50 dark:bg-[#11101b]">
                <div
                    onClick={() => setShowOutput((v) => !v)}
                    className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
                >
                    <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[#6d6b80] dark:text-[#9a97b0]">
                        <Terminal size={11} />
                        <span>Test Output</span>
                        {outputLogs.length > 0 && (
                            <span className="font-mono text-[9.5px] opacity-75">({outputLogs.length})</span>
                        )}
                    </div>
                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {outputLogs.length > 0 && (
                            <button
                                type="button"
                                onClick={onClearOutput}
                                className="px-1.5 py-0.5 rounded text-[9.5px] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white"
                            >
                                Clear
                            </button>
                        )}
                        {showOutput ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </div>
                </div>
                {showOutput && (
                    <pre className="max-h-[160px] overflow-y-auto px-2.5 pb-2 text-[10px] font-mono leading-relaxed text-[#383649] dark:text-[#c5c2d9] whitespace-pre-wrap break-words select-text">
                        {outputLogs.length > 0 ? outputLogs.join('') : 'No test output yet.'}
                    </pre>
                )}
            </div>
        </section>
    );
};
