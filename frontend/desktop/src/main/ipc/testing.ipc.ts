import { BrowserWindow, IpcMain } from 'electron';
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    resolveExecutable,
    resolveNodeExecutable,
    resolvePythonForModule,
    withNodeRuntimeEnv,
} from '../utils/toolchain';
import { safeSendToWindow } from '../utils/safeIpcSend';

export type TestFrameworkId = 'pytest' | 'vitest' | 'jest' | 'mocha' | 'cargo' | 'go' | 'node';
export type TestStatus = 'idle' | 'running' | 'passed' | 'failed' | 'skipped' | 'error';

export interface DiscoveredTestCase {
    id: string;
    name: string;
    fullName: string;
    filePath: string;
    rootPath: string;
    line: number;
    framework: TestFrameworkId;
    suiteName?: string;
}

export interface DiscoveredTestSuite {
    id: string;
    name: string;
    filePath: string;
    rootPath: string;
    framework: TestFrameworkId;
    tests: DiscoveredTestCase[];
}

export interface TestRunResult {
    testId: string;
    filePath: string;
    line?: number;
    name: string;
    fullName?: string;
    status: TestStatus;
    durationMs?: number;
    message?: string;
    output?: string;
}

export interface TestRunRequest {
    rootPath: string;
    framework?: TestFrameworkId;
    filePath?: string;
    testName?: string;
    fullName?: string;
    testIds?: string[];
}

const SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    '.venv',
    'venv',
    'env',
    '__pycache__',
    'dist',
    'build',
    'out',
    'target',
    '.next',
    '.nuxt',
    '.cache',
    'coverage',
    '.pytest_cache',
    '.mypy_cache',
]);

const activeRuns = new Map<string, ChildProcess>();
let runCounter = 1;

function sendTestEvent(win: BrowserWindow | null, payload: Record<string, any>): void {
    safeSendToWindow(win, 'testing:event', payload);
}

function normPathKey(p: string): string {
    return (p || '').replace(/\\/g, '/').toLowerCase();
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readPackageJson(rootPath: string): any | null {
    try {
        const pkgPath = path.join(rootPath, 'package.json');
        if (!fs.existsSync(pkgPath)) return null;
        return JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    } catch {
        return null;
    }
}

function detectJsFramework(rootPath: string): TestFrameworkId {
    const pkg = readPackageJson(rootPath);
    const allDeps = {
        ...(pkg?.dependencies || {}),
        ...(pkg?.devDependencies || {}),
    };
    const testScript = String(pkg?.scripts?.test || '').toLowerCase();

    if (
        allDeps.vitest ||
        testScript.includes('vitest') ||
        fs.existsSync(path.join(rootPath, 'vitest.config.ts')) ||
        fs.existsSync(path.join(rootPath, 'vitest.config.js')) ||
        fs.existsSync(path.join(rootPath, 'vitest.config.mts'))
    ) {
        return 'vitest';
    }
    if (
        allDeps.jest ||
        testScript.includes('jest') ||
        fs.existsSync(path.join(rootPath, 'jest.config.js')) ||
        fs.existsSync(path.join(rootPath, 'jest.config.ts')) ||
        fs.existsSync(path.join(rootPath, 'jest.config.mjs')) ||
        Boolean(pkg?.jest)
    ) {
        return 'jest';
    }
    if (
        allDeps.mocha ||
        testScript.includes('mocha') ||
        fs.existsSync(path.join(rootPath, '.mocharc.json')) ||
        fs.existsSync(path.join(rootPath, '.mocharc.js'))
    ) {
        return 'mocha';
    }
    return 'vitest';
}

function isPythonTestFile(fileName: string): boolean {
    const lower = fileName.toLowerCase();
    return lower.endsWith('.py') && (lower.startsWith('test_') || lower.endsWith('_test.py'));
}

function isJsTestFile(fileName: string, fullPath: string): boolean {
    const lower = fileName.toLowerCase();
    if (!/\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(lower)) return false;
    if (/\.(test|spec)\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(lower)) return true;
    const normalized = fullPath.replace(/\\/g, '/').toLowerCase();
    return normalized.includes('/__tests__/');
}

export function parsePythonTests(filePath: string, rootPath: string, content: string): DiscoveredTestCase[] {
    const lines = content.split(/\r?\n/);
    const tests: DiscoveredTestCase[] = [];
    let currentClass: { name: string; indent: number } | null = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indentMatch = line.match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1].length : 0;

        if (currentClass && indent <= currentClass.indent && !trimmed.startsWith('@')) {
            currentClass = null;
        }

        const classMatch = line.match(/^(\s*)class\s+(Test[A-Za-z0-9_]*)\b/);
        if (classMatch) {
            currentClass = { name: classMatch[2], indent: classMatch[1].length };
            continue;
        }

        const fnMatch = line.match(/^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/);
        if (fnMatch) {
            const fnIndent = fnMatch[1].length;
            const fnName = fnMatch[2];
            const inClass = currentClass && fnIndent > currentClass.indent ? currentClass.name : undefined;
            const fullName = inClass ? `${inClass}::${fnName}` : fnName;
            tests.push({
                id: `pytest::${filePath}::${fullName}`,
                name: fnName,
                fullName,
                filePath,
                rootPath,
                line: i + 1,
                framework: 'pytest',
                suiteName: inClass,
            });
        }
    }

    return tests;
}

export function parseJsTests(
    filePath: string,
    rootPath: string,
    content: string,
    framework: TestFrameworkId
): DiscoveredTestCase[] {
    const lines = content.split(/\r?\n/);
    const tests: DiscoveredTestCase[] = [];
    const describeStack: Array<{ title: string; depth: number }> = [];
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//')) continue;

        const descMatch = line.match(/^\s*(?:describe|suite|context)(?:\.(?:only|skip|each\([^)]*\)))?\(\s*(['"`])((?:\\.|(?!\1).)+)\1/);
        if (descMatch) {
            describeStack.push({ title: descMatch[2], depth: braceDepth });
        } else {
            const testMatch = line.match(/^\s*(?:it|test)(?:\.(?:only|skip|concurrent|todo|each\([^)]*\)))?\(\s*(['"`])((?:\\.|(?!\1).)+)\1/);
            if (testMatch) {
                const name = testMatch[2];
                const suiteName = describeStack.map((d) => d.title).join(' > ') || undefined;
                const fullName = suiteName ? `${suiteName} ${name}` : name;
                tests.push({
                    id: `${framework}::${filePath}::${fullName}::L${i + 1}`,
                    name,
                    fullName,
                    filePath,
                    rootPath,
                    line: i + 1,
                    framework,
                    suiteName,
                });
            }
        }

        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        braceDepth = Math.max(0, braceDepth + opens - closes);

        while (describeStack.length > 0 && braceDepth <= describeStack[describeStack.length - 1].depth) {
            describeStack.pop();
        }
    }

    return tests;
}

export function parseRustTests(filePath: string, rootPath: string, content: string): DiscoveredTestCase[] {
    const lines = content.split(/\r?\n/);
    const tests: DiscoveredTestCase[] = [];
    let sawTestAttr = false;

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (/^#\[(?:[\w:]+::)?test(?:\(.*\))?\]/.test(trimmed)) {
            sawTestAttr = true;
            continue;
        }
        if (sawTestAttr) {
            if (trimmed.startsWith('#[') || trimmed === '') continue;
            const fnMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)\s*\(/);
            if (fnMatch) {
                const name = fnMatch[1];
                tests.push({
                    id: `cargo::${filePath}::${name}`,
                    name,
                    fullName: name,
                    filePath,
                    rootPath,
                    line: i + 1,
                    framework: 'cargo',
                });
            }
            sawTestAttr = false;
        }
    }
    return tests;
}

export function parseGoTests(filePath: string, rootPath: string, content: string): DiscoveredTestCase[] {
    const lines = content.split(/\r?\n/);
    const tests: DiscoveredTestCase[] = [];
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^func\s+(Test[A-Za-z0-9_]+)\s*\(/);
        if (m) {
            const name = m[1];
            tests.push({
                id: `go::${filePath}::${name}`,
                name,
                fullName: name,
                filePath,
                rootPath,
                line: i + 1,
                framework: 'go',
            });
        }
    }
    return tests;
}

export function discoverTestsForRoot(rootPath: string): {
    suites: DiscoveredTestSuite[];
    frameworks: TestFrameworkId[];
} {
    if (!rootPath || !fs.existsSync(rootPath)) {
        return { suites: [], frameworks: [] };
    }

    const suites: DiscoveredTestSuite[] = [];
    const foundFrameworks = new Set<TestFrameworkId>();
    const jsFramework = detectJsFramework(rootPath);
    const hasCargo = fs.existsSync(path.join(rootPath, 'Cargo.toml'));
    const hasGoMod = fs.existsSync(path.join(rootPath, 'go.mod'));

    let visitedFiles = 0;
    const maxVisitedFiles = 2500;

    const walk = (dir: string, depth: number) => {
        if (depth > 8 || visitedFiles >= maxVisitedFiles) return;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            if (visitedFiles >= maxVisitedFiles) break;
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) {
                    if (entry.name !== '__tests__') continue;
                }
                walk(path.join(dir, entry.name), depth + 1);
                continue;
            }

            if (!entry.isFile()) continue;
            visitedFiles++;
            const fullPath = path.join(dir, entry.name);
            const relPath = path.relative(rootPath, fullPath).replace(/\\/g, '/');

            let framework: TestFrameworkId | null = null;
            if (isPythonTestFile(entry.name)) {
                framework = 'pytest';
            } else if (isJsTestFile(entry.name, fullPath)) {
                framework = jsFramework;
            } else if (hasCargo && entry.name.toLowerCase().endsWith('.rs')) {
                framework = 'cargo';
            } else if ((hasGoMod || entry.name.toLowerCase().endsWith('_test.go')) && entry.name.toLowerCase().endsWith('_test.go')) {
                framework = 'go';
            }

            if (!framework) continue;

            let content = '';
            try {
                const stat = fs.statSync(fullPath);
                if (stat.size > 1024 * 1024) continue;
                content = fs.readFileSync(fullPath, 'utf-8');
            } catch {
                continue;
            }

            let tests: DiscoveredTestCase[] = [];
            if (framework === 'pytest') {
                tests = parsePythonTests(fullPath, rootPath, content);
            } else if (framework === 'cargo') {
                tests = parseRustTests(fullPath, rootPath, content);
            } else if (framework === 'go') {
                tests = parseGoTests(fullPath, rootPath, content);
            } else {
                tests = parseJsTests(fullPath, rootPath, content, framework);
            }

            if (tests.length > 0) {
                foundFrameworks.add(framework);
                suites.push({
                    id: fullPath,
                    name: relPath || entry.name,
                    filePath: fullPath,
                    rootPath,
                    framework,
                    tests,
                });
            }
        }
    };

    walk(rootPath, 0);

    suites.sort((a, b) => a.name.localeCompare(b.name));
    return { suites, frameworks: Array.from(foundFrameworks) };
}

export async function discoverTestsForRootAsync(rootPath: string): Promise<{
    suites: DiscoveredTestSuite[];
    frameworks: TestFrameworkId[];
}> {
    if (!rootPath || !fs.existsSync(rootPath)) {
        return { suites: [], frameworks: [] };
    }

    const suites: DiscoveredTestSuite[] = [];
    const foundFrameworks = new Set<TestFrameworkId>();
    const jsFramework = detectJsFramework(rootPath);
    const hasCargo = fs.existsSync(path.join(rootPath, 'Cargo.toml'));
    const hasGoMod = fs.existsSync(path.join(rootPath, 'go.mod'));

    let visitedFiles = 0;
    const maxVisitedFiles = 2500;

    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 8 || visitedFiles >= maxVisitedFiles) return;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            if (visitedFiles >= maxVisitedFiles) break;
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) {
                    if (entry.name !== '__tests__') continue;
                }
                await walk(path.join(dir, entry.name), depth + 1);
                continue;
            }

            if (!entry.isFile()) continue;
            visitedFiles++;
            if (visitedFiles % 40 === 0) {
                await new Promise<void>((r) => setImmediate(r));
            }
            const fullPath = path.join(dir, entry.name);
            const relPath = path.relative(rootPath, fullPath).replace(/\\/g, '/');

            let framework: TestFrameworkId | null = null;
            if (isPythonTestFile(entry.name)) {
                framework = 'pytest';
            } else if (isJsTestFile(entry.name, fullPath)) {
                framework = jsFramework;
            } else if (hasCargo && entry.name.toLowerCase().endsWith('.rs')) {
                framework = 'cargo';
            } else if ((hasGoMod || entry.name.toLowerCase().endsWith('_test.go')) && entry.name.toLowerCase().endsWith('_test.go')) {
                framework = 'go';
            }

            if (!framework) continue;

            let content = '';
            try {
                const st = await fs.promises.stat(fullPath);
                if (st.size > 1024 * 1024) continue;
                content = await fs.promises.readFile(fullPath, 'utf-8');
            } catch {
                continue;
            }

            let tests: DiscoveredTestCase[] = [];
            if (framework === 'pytest') {
                tests = parsePythonTests(fullPath, rootPath, content);
            } else if (framework === 'cargo') {
                tests = parseRustTests(fullPath, rootPath, content);
            } else if (framework === 'go') {
                tests = parseGoTests(fullPath, rootPath, content);
            } else {
                tests = parseJsTests(fullPath, rootPath, content, framework);
            }

            if (tests.length > 0) {
                foundFrameworks.add(framework);
                suites.push({
                    id: fullPath,
                    name: relPath || entry.name,
                    filePath: fullPath,
                    rootPath,
                    framework,
                    tests,
                });
            }
        }
    };

    await walk(rootPath, 0);

    suites.sort((a, b) => a.name.localeCompare(b.name));
    return { suites, frameworks: Array.from(foundFrameworks) };
}

const PYTEST_INLINE_RUNNER = [
    'import sys, json, pytest',
    'class SutraPlugin:',
    '    def __init__(self):',
    '        self.reported = set()',
    '    def pytest_runtest_logreport(self, report):',
    '        emit = False',
    '        status = None',
    '        msg = ""',
    '        if report.when == "call":',
    '            emit = True',
    '            status = "passed" if report.passed else ("skipped" if report.skipped else "failed")',
    '            if report.failed:',
    '                msg = getattr(report, "longreprtext", str(report.longrepr or ""))',
    '        elif report.when == "setup" and not report.passed:',
    '            emit = True',
    '            status = "skipped" if report.skipped else "failed"',
    '            msg = getattr(report, "longreprtext", str(report.longrepr or ""))',
    '        elif report.when == "teardown" and report.failed:',
    '            if report.nodeid not in self.reported:',
    '                emit = True',
    '                status = "failed"',
    '                msg = getattr(report, "longreprtext", str(report.longrepr or ""))',
    '        if emit and status:',
    '            self.reported.add(report.nodeid)',
    '            loc = getattr(report, "location", ("", 0, ""))',
    '            payload = {',
    '                "nodeid": report.nodeid,',
    '                "fspath": str(loc[0] or ""),',
    '                "lineno": int((loc[1] or 0) + 1) if loc[1] is not None else 0,',
    '                "domain": str(loc[2] or ""),',
    '                "status": status,',
    '                "durationMs": round(float(getattr(report, "duration", 0.0)) * 1000.0, 2),',
    '                "message": msg[:4000] if msg else "",',
    '            }',
    '            print("__SUTRA_TEST_JSON__:" + json.dumps(payload), flush=True)',
    'rc = pytest.main(sys.argv[1:], plugins=[SutraPlugin()])',
    'sys.exit(rc)',
].join('\n');

function findJsTestBinary(rootPath: string, pkgName: 'vitest' | 'jest' | 'mocha'): {
    command: string;
    baseArgs: string[];
    useShell: boolean;
} {
    const entryMap: Record<string, string[]> = {
        vitest: ['vitest/vitest.mjs'],
        jest: ['jest/bin/jest.js', 'jest-cli/bin/jest.js'],
        mocha: ['mocha/bin/mocha.js'],
    };

    let dir = path.resolve(rootPath);
    for (let i = 0; i < 4; i++) {
        for (const relEntry of entryMap[pkgName]) {
            const candidate = path.join(dir, 'node_modules', ...relEntry.split('/'));
            if (fs.existsSync(candidate)) {
                return {
                    command: resolveNodeExecutable(),
                    baseArgs: [candidate],
                    useShell: false,
                };
            }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }

    const npxBin = resolveExecutable(process.platform === 'win32' ? ['npx.cmd', 'npx'] : ['npx']) || 'npx';
    return {
        command: npxBin,
        baseArgs: ['--no-install', pkgName],
        useShell: process.platform === 'win32',
    };
}

function matchDiscoveredId(
    discoveredCases: DiscoveredTestCase[],
    filePath: string,
    titleOrFull: string,
    line?: number
): string | undefined {
    const fKey = normPathKey(filePath);
    const sameFile = discoveredCases.filter((c) => normPathKey(c.filePath) === fKey);
    const pool = sameFile.length > 0 ? sameFile : discoveredCases;

    if (line && line > 0) {
        const byLine = pool.find((c) => Math.abs(c.line - line) <= 1);
        if (byLine) return byLine.id;
    }
    const lowerTarget = titleOrFull.trim().toLowerCase();
    const byFull = pool.find((c) => c.fullName.toLowerCase() === lowerTarget || c.name.toLowerCase() === lowerTarget);
    if (byFull) return byFull.id;

    // Prefix / parameterized / ancestor match
    const strippedParam = lowerTarget.replace(/\[.*\]$/, '');
    const bySub = pool.find(
        (c) => c.fullName.toLowerCase().endsWith(`::${strippedParam}`) || c.name.toLowerCase() === strippedParam
    );
    return bySub?.id;
}

function startTestRun(win: BrowserWindow | null, req: TestRunRequest): { ok: boolean; runId: string; error?: string } {
    const rootPath = req.rootPath;
    if (!rootPath || !fs.existsSync(rootPath)) {
        return { ok: false, runId: '', error: 'Workspace root directory not found' };
    }

    const runId = `testrun-${Date.now()}-${runCounter++}`;
    const discovered = discoverTestsForRoot(rootPath);
    const allCases = discovered.suites.flatMap((s) => s.tests);

    let framework: TestFrameworkId | undefined = req.framework;
    if (!framework && req.filePath) {
        const lower = path.basename(req.filePath).toLowerCase();
        if (lower.endsWith('.py')) framework = 'pytest';
        else if (lower.endsWith('.rs')) framework = 'cargo';
        else if (lower.endsWith('_test.go')) framework = 'go';
        else framework = detectJsFramework(rootPath);
    }
    if (!framework) {
        framework = discovered.frameworks[0] || detectJsFramework(rootPath);
    }

    const targetRelFile = req.filePath ? path.relative(rootPath, req.filePath).replace(/\\/g, '/') : '';
    const startedAt = Date.now();
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const seenResultIds = new Set<string>();

    const recordAndEmitResult = (res: TestRunResult) => {
        if (!seenResultIds.has(res.testId)) {
            seenResultIds.add(res.testId);
            if (res.status === 'passed') passed++;
            else if (res.status === 'failed' || res.status === 'error') failed++;
            else if (res.status === 'skipped') skipped++;
        }
        sendTestEvent(win, { type: 'test-result', runId, result: res });
    };

    sendTestEvent(win, {
        type: 'run-started',
        runId,
        rootPath,
        framework,
        filePath: req.filePath || null,
        testIds: req.testIds || null,
    });

    // ─── PYTEST RUNNER ────────────────────────────────────────────────
    if (framework === 'pytest') {
        const pyMod = resolvePythonForModule('pytest', rootPath);
        if (!pyMod || !pyMod.available) {
            const msg = 'pytest is not installed in the active Python environment. Run `pip install pytest` in your terminal.';
            sendTestEvent(win, { type: 'output', runId, text: `${msg}\n` });
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed: 0, failed: 0, skipped: 0, durationMs: Date.now() - startedAt, exitCode: 1, error: msg },
            });
            return { ok: false, runId, error: msg };
        }

        const pytestArgs: string[] = ['-v', '--tb=short'];
        if (targetRelFile && req.fullName) {
            pytestArgs.push(`${targetRelFile}::${req.fullName}`);
        } else if (targetRelFile) {
            pytestArgs.push(targetRelFile);
        } else if (req.testName) {
            pytestArgs.push('-k', req.testName);
        }

        const child = spawn(pyMod.pythonPath, ['-u', '-c', PYTEST_INLINE_RUNNER, ...pytestArgs], {
            cwd: rootPath,
            env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONPATH: rootPath },
            windowsHide: true,
        });
        activeRuns.set(runId, child);

        let stdoutBuf = '';
        child.stdout?.on('data', (chunk: Buffer) => {
            stdoutBuf += chunk.toString('utf-8');
            const lines = stdoutBuf.split(/\r?\n/);
            stdoutBuf = lines.pop() ?? '';
            for (const line of lines) {
                if (line.startsWith('__SUTRA_TEST_JSON__:')) {
                    try {
                        const data = JSON.parse(line.slice('__SUTRA_TEST_JSON__:'.length));
                        const nodeParts = String(data.nodeid || '').split('::');
                        const rawRelFile = nodeParts[0] || '';
                        const absFile = path.isAbsolute(rawRelFile) ? rawRelFile : path.resolve(rootPath, rawRelFile);
                        const qualName = nodeParts.slice(1).join('::');
                        const baseTestName = (nodeParts[nodeParts.length - 1] || qualName).replace(/\[.*\]$/, '');
                        const matchedId =
                            matchDiscoveredId(allCases, absFile, qualName, data.lineno) ||
                            `pytest::${absFile}::${qualName}`;

                        recordAndEmitResult({
                            testId: matchedId,
                            filePath: absFile,
                            line: data.lineno || undefined,
                            name: baseTestName,
                            fullName: qualName,
                            status: data.status,
                            durationMs: data.durationMs,
                            message: data.message || undefined,
                        });
                    } catch {
                        // ignore malformed event
                    }
                } else {
                    sendTestEvent(win, { type: 'output', runId, text: `${line}\n` });
                }
            }
        });

        child.stderr?.on('data', (chunk: Buffer) => {
            sendTestEvent(win, { type: 'output', runId, text: chunk.toString('utf-8') });
        });

        child.on('close', (code) => {
            if (stdoutBuf.trim() && !stdoutBuf.startsWith('__SUTRA_TEST_JSON__:')) {
                sendTestEvent(win, { type: 'output', runId, text: stdoutBuf });
            }
            activeRuns.delete(runId);
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: {
                    passed,
                    failed,
                    skipped,
                    durationMs: Date.now() - startedAt,
                    exitCode: code ?? 0,
                },
            });
        });

        child.on('error', (err) => {
            activeRuns.delete(runId);
            sendTestEvent(win, { type: 'output', runId, text: `[Error] ${err.message}\n` });
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed, failed, skipped, durationMs: Date.now() - startedAt, exitCode: 1, error: err.message },
            });
        });

        return { ok: true, runId };
    }

    // ─── VITEST / JEST / MOCHA RUNNERS ────────────────────────────────
    if (framework === 'vitest' || framework === 'jest' || framework === 'mocha') {
        const tmpJson = path.join(os.tmpdir(), `sutra-${framework}-${runId}.json`);
        const runner = findJsTestBinary(rootPath, framework);
        const args = [...runner.baseArgs];

        if (framework === 'vitest') {
            args.push('run');
            if (targetRelFile) args.push(targetRelFile);
            if (req.testName || req.fullName) {
                args.push('-t', req.fullName || req.testName!);
            }
            args.push('--reporter=verbose', '--reporter=json', `--outputFile=${tmpJson}`);
        } else if (framework === 'jest') {
            if (targetRelFile) args.push(targetRelFile);
            if (req.testName || req.fullName) {
                args.push('-t', escapeRegExp(req.fullName || req.testName!));
            }
            args.push('--json', `--outputFile=${tmpJson}`, '--testLocationInResults');
        } else {
            if (targetRelFile) args.push(targetRelFile);
            if (req.testName || req.fullName) {
                args.push('--grep', escapeRegExp(req.fullName || req.testName!));
            }
            args.push('--reporter', 'json');
        }

        const child = spawn(runner.command, args, {
            cwd: rootPath,
            env: withNodeRuntimeEnv(runner.command, { ...process.env, FORCE_COLOR: '0', CI: '1' }),
            shell: runner.useShell,
            windowsHide: true,
        });
        activeRuns.set(runId, child);

        let mochaJsonBuf = '';
        child.stdout?.on('data', (chunk: Buffer) => {
            const str = chunk.toString('utf-8');
            if (framework === 'mocha') mochaJsonBuf += str;
            sendTestEvent(win, { type: 'output', runId, text: str });
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            sendTestEvent(win, { type: 'output', runId, text: chunk.toString('utf-8') });
        });

        child.on('close', (code) => {
            activeRuns.delete(runId);

            if (framework === 'vitest' || framework === 'jest') {
                try {
                    if (fs.existsSync(tmpJson)) {
                        const report = JSON.parse(fs.readFileSync(tmpJson, 'utf-8'));
                        const fileResults = Array.isArray(report?.testResults) ? report.testResults : [];
                        for (const fr of fileResults) {
                            const fPath = fr.name || '';
                            const assertions = Array.isArray(fr.assertionResults) ? fr.assertionResults : [];
                            for (const ar of assertions) {
                                const statusRaw = String(ar.status || '').toLowerCase();
                                const status: TestStatus =
                                    statusRaw === 'passed'
                                        ? 'passed'
                                        : statusRaw === 'pending' || statusRaw === 'skipped' || statusRaw === 'todo'
                                            ? 'skipped'
                                            : 'failed';
                                const fullName = ar.fullName || [...(ar.ancestorTitles || []), ar.title].filter(Boolean).join(' > ');
                                const line = ar.location?.line;
                                const matchedId =
                                    matchDiscoveredId(allCases, fPath, fullName || ar.title, line) ||
                                    `${framework}::${fPath}::${fullName}`;

                                recordAndEmitResult({
                                    testId: matchedId,
                                    filePath: fPath,
                                    line,
                                    name: ar.title || fullName,
                                    fullName,
                                    status,
                                    durationMs: typeof ar.duration === 'number' ? Math.round(ar.duration) : undefined,
                                    message: Array.isArray(ar.failureMessages) && ar.failureMessages.length > 0
                                        ? ar.failureMessages.join('\n').slice(0, 4000)
                                        : undefined,
                                });
                            }
                        }
                    }
                } catch {
                    // ignore json parse failure
                } finally {
                    try { if (fs.existsSync(tmpJson)) fs.unlinkSync(tmpJson); } catch {}
                }
            } else if (framework === 'mocha') {
                try {
                    const report = JSON.parse(mochaJsonBuf);
                    const allTests = [
                        ...(report.passes || []).map((t: any) => ({ t, status: 'passed' as TestStatus })),
                        ...(report.failures || []).map((t: any) => ({ t, status: 'failed' as TestStatus })),
                        ...(report.pending || []).map((t: any) => ({ t, status: 'skipped' as TestStatus })),
                    ];
                    for (const { t, status } of allTests) {
                        const fPath = t.file || req.filePath || '';
                        const matchedId =
                            matchDiscoveredId(allCases, fPath, t.fullTitle || t.title) ||
                            `mocha::${fPath}::${t.fullTitle || t.title}`;
                        recordAndEmitResult({
                            testId: matchedId,
                            filePath: fPath,
                            name: t.title || t.fullTitle,
                            fullName: t.fullTitle,
                            status,
                            durationMs: t.duration,
                            message: t.err?.message || t.err?.stack || undefined,
                        });
                    }
                } catch {
                    // ignore
                }
            }

            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: {
                    passed,
                    failed,
                    skipped,
                    durationMs: Date.now() - startedAt,
                    exitCode: code ?? 0,
                },
            });
        });

        child.on('error', (err) => {
            activeRuns.delete(runId);
            try { if (fs.existsSync(tmpJson)) fs.unlinkSync(tmpJson); } catch {}
            sendTestEvent(win, { type: 'output', runId, text: `[Error] ${err.message}\n` });
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed, failed, skipped, durationMs: Date.now() - startedAt, exitCode: 1, error: err.message },
            });
        });

        return { ok: true, runId };
    }

    // ─── CARGO TEST RUNNER ────────────────────────────────────────────
    if (framework === 'cargo') {
        const cargoBin = resolveExecutable(process.platform === 'win32' ? ['cargo.exe', 'cargo'] : ['cargo']);
        if (!cargoBin) {
            const msg = 'cargo executable not found in PATH.';
            sendTestEvent(win, { type: 'output', runId, text: `${msg}\n` });
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed: 0, failed: 0, skipped: 0, durationMs: 0, exitCode: 1, error: msg },
            });
            return { ok: false, runId, error: msg };
        }

        const args = ['test'];
        if (req.testName) args.push(req.testName);
        else if (req.filePath) {
            const stem = path.basename(req.filePath, '.rs');
            if (stem && stem !== 'lib' && stem !== 'main') args.push(stem);
        }
        args.push('--', '--nocapture');

        const child = spawn(cargoBin, args, { cwd: rootPath, windowsHide: true });
        activeRuns.set(runId, child);

        let buf = '';
        const processLines = (chunkStr: string) => {
            buf += chunkStr;
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? '';
            for (const line of lines) {
                sendTestEvent(win, { type: 'output', runId, text: `${line}\n` });
                const m = line.match(/^test\s+([^\s]+)\s+\.\.\.\s+(ok|FAILED|ignored)/);
                if (m) {
                    const rawName = m[1];
                    const shortName = rawName.split('::').pop() || rawName;
                    const status: TestStatus = m[2] === 'ok' ? 'passed' : m[2] === 'ignored' ? 'skipped' : 'failed';
                    const matched = allCases.find((c) => c.name === shortName);
                    recordAndEmitResult({
                        testId: matched?.id || `cargo::${req.filePath || rootPath}::${shortName}`,
                        filePath: matched?.filePath || req.filePath || rootPath,
                        line: matched?.line,
                        name: shortName,
                        fullName: rawName,
                        status,
                    });
                }
            }
        };

        child.stdout?.on('data', (c: Buffer) => processLines(c.toString('utf-8')));
        child.stderr?.on('data', (c: Buffer) => sendTestEvent(win, { type: 'output', runId, text: c.toString('utf-8') }));
        child.on('close', (code) => {
            activeRuns.delete(runId);
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed, failed, skipped, durationMs: Date.now() - startedAt, exitCode: code ?? 0 },
            });
        });

        return { ok: true, runId };
    }

    // ─── GO TEST RUNNER ───────────────────────────────────────────────
    if (framework === 'go') {
        const goBin = resolveExecutable(process.platform === 'win32' ? ['go.exe', 'go'] : ['go']);
        if (!goBin) {
            const msg = 'go executable not found in PATH.';
            sendTestEvent(win, { type: 'output', runId, text: `${msg}\n` });
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed: 0, failed: 0, skipped: 0, durationMs: 0, exitCode: 1, error: msg },
            });
            return { ok: false, runId, error: msg };
        }

        const pkgTarget = req.filePath
            ? `./${path.relative(rootPath, path.dirname(req.filePath)).replace(/\\/g, '/') || '.'}`
            : './...';
        const args = ['test', '-json', pkgTarget];
        if (req.testName) args.push('-run', `^${escapeRegExp(req.testName)}$`);

        const child = spawn(goBin, args, { cwd: rootPath, windowsHide: true });
        activeRuns.set(runId, child);

        let buf = '';
        const outputByTest = new Map<string, string[]>();
        child.stdout?.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf-8');
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? '';
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const ev = JSON.parse(line);
                    if (ev.Output) {
                        sendTestEvent(win, { type: 'output', runId, text: ev.Output });
                        if (ev.Test) {
                            const arr = outputByTest.get(ev.Test) || [];
                            arr.push(ev.Output);
                            outputByTest.set(ev.Test, arr);
                        }
                    }
                    if (ev.Test && (ev.Action === 'pass' || ev.Action === 'fail' || ev.Action === 'skip')) {
                        const matched = allCases.find((c) => c.name === ev.Test);
                        const status: TestStatus =
                            ev.Action === 'pass' ? 'passed' : ev.Action === 'skip' ? 'skipped' : 'failed';
                        recordAndEmitResult({
                            testId: matched?.id || `go::${req.filePath || rootPath}::${ev.Test}`,
                            filePath: matched?.filePath || req.filePath || rootPath,
                            line: matched?.line,
                            name: ev.Test,
                            fullName: ev.Test,
                            status,
                            durationMs: typeof ev.Elapsed === 'number' ? Math.round(ev.Elapsed * 1000) : undefined,
                            message: status === 'failed' ? (outputByTest.get(ev.Test) || []).join('') : undefined,
                        });
                    }
                } catch {
                    sendTestEvent(win, { type: 'output', runId, text: `${line}\n` });
                }
            }
        });
        child.stderr?.on('data', (c: Buffer) => sendTestEvent(win, { type: 'output', runId, text: c.toString('utf-8') }));
        child.on('close', (code) => {
            activeRuns.delete(runId);
            sendTestEvent(win, {
                type: 'run-finished',
                runId,
                summary: { passed, failed, skipped, durationMs: Date.now() - startedAt, exitCode: code ?? 0 },
            });
        });

        return { ok: true, runId };
    }

    const unsupportedMsg = `No supported test runner configured for framework: ${framework}`;
    sendTestEvent(win, {
        type: 'run-finished',
        runId,
        summary: { passed: 0, failed: 0, skipped: 0, durationMs: 0, exitCode: 1, error: unsupportedMsg },
    });
    return { ok: false, runId, error: unsupportedMsg };
}

export function stopAllTestRuns(): void {
    for (const [id, proc] of activeRuns) {
        try { proc.kill(); } catch {}
        activeRuns.delete(id);
    }
}

export function registerTestingHandlers(ipcMain: IpcMain, getMainWindow: BrowserWindow | null | (() => BrowserWindow | null)): void {
    const resolveWin = () => (typeof getMainWindow === 'function' ? getMainWindow() : getMainWindow);

    ipcMain.handle('testing:discover', async (_, roots: string[] | string) => {
        const list = Array.isArray(roots) ? roots : (roots ? [roots] : []);
        const suites: DiscoveredTestSuite[] = [];
        const frameworks = new Set<TestFrameworkId>();
        for (const root of list) {
            const res = await discoverTestsForRootAsync(root);
            suites.push(...res.suites);
            res.frameworks.forEach((f) => frameworks.add(f));
        }
        return {
            suites,
            frameworks: Array.from(frameworks),
        };
    });

    ipcMain.handle('testing:run', async (_, req: TestRunRequest) => {
        return startTestRun(resolveWin(), req);
    });

    ipcMain.handle('testing:stop', async (_, runId?: string) => {
        if (runId && activeRuns.has(runId)) {
            const proc = activeRuns.get(runId)!;
            try { proc.kill(); } catch {}
            activeRuns.delete(runId);
            return { ok: true };
        }
        stopAllTestRuns();
        return { ok: true };
    });
}
