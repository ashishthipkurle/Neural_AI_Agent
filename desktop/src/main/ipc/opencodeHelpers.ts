import * as fs from 'fs';
import * as path from 'path';

export interface ShilpiTaskStep {
    id: number | string;
    title: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
}

const COMPACTION_TEXT_PATTERNS: RegExp[] = [
    /we need to produce a (?:new )?(?:combined )?summary based on conversation/i,
    /previous request exceeded (?:provider'?s )?size limit due to large media attachments/i,
    /conversation only contains\s*['"]?\[User\]:/i,
    /\bprior summary:\s*objective:/i,
    /\blet'?s (?:fill sections|produce final|craft summary accordingly)\b/i,
    /\bwork state:\s*completed:/i,
];

export function isOpencodeCompactionText(text: string): boolean {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    return COMPACTION_TEXT_PATTERNS.some((re) => re.test(trimmed));
}

export function detectReasoningLoop(
    accumulatedReasoning: string,
    hasProducedActionOrText: boolean
): { looped: boolean; reason?: string } {
    const text = String(accumulatedReasoning || '');
    if (!text) return { looped: false };

    if (isOpencodeCompactionText(text)) {
        return {
            looped: true,
            reason: 'Stopped internal summarization/compaction loop on Shilpi 2.',
        };
    }

    if (!hasProducedActionOrText && text.length > 10_000) {
        return {
            looped: true,
            reason: 'Stopped Shilpi 2 run after extended reasoning (>10k chars) without tool or code output.',
        };
    }

    // Detect repeated >=48-char lines or sentences occurring >=3 times
    const counts = new Map<string, number>();
    const chunks = text.split(/(?:\r?\n|[.!?]\s+)/);
    for (const raw of chunks) {
        const norm = raw.trim().toLowerCase().replace(/\s+/g, ' ');
        if (norm.length < 48) continue;
        const next = (counts.get(norm) || 0) + 1;
        if (next >= 3) {
            return {
                looped: true,
                reason: 'Stopped repetitive reasoning loop to avoid wasting tokens.',
            };
        }
        counts.set(norm, next);
    }

    return { looped: false };
}

export function resolveShilpi2SessionKey(
    workspaceKey: string,
    modelRef?: { providerID: string; modelID: string },
    chatSessionId?: string
): string {
    const modelPart = modelRef ? `${modelRef.providerID}/${modelRef.modelID}` : 'auto';
    const chatPart = (chatSessionId || 'default').trim() || 'default';
    return `${workspaceKey}::${modelPart}::${chatPart}`;
}

export function isRunProjectInstruction(instruction: string): boolean {
    const rawUserPart = (instruction || '').split(/\[Active Editor \/ LSP Problems\]/i)[0] || '';
    const trimmed = rawUserPart.trim();
    if (!trimmed) return false;
    if (/\b(?:how\s+(?:to|do\s+i)|don'?t|do\s+not|without)\s+(?:run|start|launch|execute)\b/i.test(trimmed)) {
        return false;
    }
    return /\b(?:run|execute|start|launch|serve|preview|boot)\b/i.test(trimmed);
}

export function mapOpencodeTodosToTasks(todos: unknown): ShilpiTaskStep[] {
    if (!Array.isArray(todos)) return [];
    const mapped: ShilpiTaskStep[] = [];
    for (let idx = 0; idx < todos.length; idx++) {
        const td = todos[idx];
        if (!td || typeof td !== 'object') continue;
        const obj = td as Record<string, unknown>;
        const rawTitle = String(
            obj.content ?? obj.title ?? obj.task ?? obj.activeForm ?? ''
        ).trim();
        if (!rawTitle) continue;
        const rawStatus = String(obj.status ?? 'pending').trim().toLowerCase();
        const status: ShilpiTaskStep['status'] =
            rawStatus === 'completed' || rawStatus === 'done'
                ? 'completed'
                : rawStatus === 'in_progress' || rawStatus === 'running' || rawStatus === 'active'
                  ? 'in_progress'
                  : rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'cancelled' || rawStatus === 'canceled'
                    ? 'failed'
                    : 'pending';
        mapped.push({
            id: (typeof obj.id === 'string' || typeof obj.id === 'number') && String(obj.id).trim()
                ? (obj.id as string | number)
                : idx + 1,
            title: rawTitle,
            status,
        });
    }
    return mapped;
}

export interface Shilpi2TerminalTabMeta {
    tab_name?: string;
    create_new_tab?: boolean;
}

export function classifyTerminalTabForCommand(
    command: string,
    options?: {
        explicitTabName?: string;
        createNewTab?: boolean;
        isConcurrent?: boolean;
        concurrentIndex?: number;
        executeInPty?: boolean;
    }
): Shilpi2TerminalTabMeta {
    const cleanExplicit = String(options?.explicitTabName || '')
        .trim()
        .replace(/[^a-zA-Z0-9._ -]/g, '')
        .slice(0, 18);
    if (cleanExplicit) {
        return { tab_name: cleanExplicit, create_new_tab: true };
    }

    const cmd = String(command || '').trim();
    const tabCommentMatch = cmd.match(/^#\s*tab:\s*([a-zA-Z0-9._-]{1,18})/i);
    if (tabCommentMatch?.[1]) {
        return { tab_name: tabCommentMatch[1], create_new_tab: true };
    }

    if (options?.executeInPty) {
        return { tab_name: 'server', create_new_tab: true };
    }

    const low = cmd.toLowerCase();
    const roleName = /\b(?:npm\s+(?:i|install|ci|update)|pnpm\s+(?:i|install|add)|yarn\s+(?:add|install)|pip\s+install)\b/.test(low)
        ? 'setup'
        : /\b(?:npm\s+(?:run\s+)?test|npx\s+(?:vitest|jest|playwright)|pytest|node\s+--test)\b/.test(low)
          ? 'tests'
          : /\b(?:npm\s+run\s+build|tsc\b|vite\s+build|cargo\s+build)\b/.test(low)
            ? 'build'
            : /\b(?:npm\s+(?:run\s+)?(?:dev|start)|nodemon|uvicorn|flask\s+run)\b/.test(low)
              ? 'server'
              : undefined;

    if (options?.isConcurrent) {
        const idx = options.concurrentIndex ?? 2;
        return {
            tab_name: roleName || (idx > 1 ? `agent-${idx}` : 'agent'),
            create_new_tab: true,
        };
    }

    if (options?.createNewTab) {
        return {
            ...(roleName ? { tab_name: roleName } : {}),
            create_new_tab: true,
        };
    }

    if (roleName && roleName !== 'build') {
        return { tab_name: roleName, create_new_tab: true };
    }

    return {};
}

export interface Shilpi2TerminalEventPayload {
    command: string;
    cwd: string;
    output: string;
    exit_code: number;
}

export function extractTerminalEventFromToolPart(
    toolName: string,
    status: string,
    input: Record<string, unknown> | undefined,
    state: Record<string, unknown> | undefined,
    cwd: string
): Shilpi2TerminalEventPayload | null {
    const lowerTool = String(toolName || '').trim().toLowerCase();
    if (!['bash', 'shell', 'exec', 'terminal'].includes(lowerTool)) return null;
    if (status !== 'completed' && status !== 'error') return null;

    const meta = (state?.metadata && typeof state.metadata === 'object'
        ? state.metadata
        : {}) as Record<string, unknown>;

    const rawCmd =
        (typeof input?.command === 'string' && input.command) ||
        (typeof input?.cmd === 'string' && input.cmd) ||
        (typeof meta.command === 'string' && meta.command) ||
        '';
    const command = rawCmd.trim();
    if (!command) return null;

    const rawOutput =
        (typeof state?.output === 'string' && state.output) ||
        (typeof state?.error === 'string' && state.error) ||
        (typeof meta.output === 'string' && meta.output) ||
        '';
    const output = rawOutput.slice(0, 8000);

    const exitCandidate =
        typeof meta.exit === 'number'
            ? meta.exit
            : typeof meta.exitCode === 'number'
              ? meta.exitCode
              : typeof meta.code === 'number'
                ? meta.code
                : status === 'error'
                  ? 1
                  : 0;

    return {
        command,
        cwd,
        output,
        exit_code: exitCandidate,
    };
}

export interface Shilpi2RanCommandRecord {
    command: string;
    output: string;
    exitCode: number;
}

const SERVER_FILE_CODE_RE = /\b(?:createServer|express\s*\(|fastify\s*\(|Flask\s*\(|FastAPI\s*\(|uvicorn\.run)\b|\.listen\s*\(/i;
const SERVER_CMD_TEXT_RE = /\b(?:npm\s+(?:run\s+)?(?:dev|start)|vite|next\s+dev|nodemon|uvicorn|flask\s+run|http\.createServer|\.listen\(|Start-Process)\b|localhost:\d+/i;

export function resolveProjectLaunchCommand(options: {
    instruction: string;
    directory: string;
    activeFile?: string | null;
    ranCommands?: Shilpi2RanCommandRecord[];
    hasUnacceptedEdits?: boolean;
}): string | null {
    if (options.hasUnacceptedEdits) return null;
    if (!isRunProjectInstruction(options.instruction)) return null;

    const dir = (options.directory || '').trim();
    if (!dir) return null;

    const ran = options.ranCommands || [];
    const ranEvidence = ran.map((r) => `${r.command}\n${r.output}`).join('\n');

    const quoteTarget = (absTarget: string): string => {
        const rel = path.relative(dir, absTarget);
        const target = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absTarget;
        return target.includes(' ') ? `"${target}"` : target;
    };

    const rawActive = (options.activeFile || '').trim();
    if (rawActive) {
        const abs = path.isAbsolute(rawActive) ? rawActive : path.resolve(dir, rawActive);
        try {
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
                const ext = path.extname(abs).toLowerCase();
                const content = fs.readFileSync(abs, 'utf8');
                const isServerFile = SERVER_FILE_CODE_RE.test(content) || SERVER_CMD_TEXT_RE.test(ranEvidence);
                const directRunnerAlreadyFinishedCleanly =
                    !isServerFile &&
                    ran.some(
                        (r) =>
                            r.exitCode === 0 &&
                            !/--check\b/i.test(r.command) &&
                            r.command.toLowerCase().includes(path.basename(abs).toLowerCase())
                    );
                if (directRunnerAlreadyFinishedCleanly) {
                    return null;
                }
                const targetArg = quoteTarget(abs);
                if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
                    return `node ${targetArg}`;
                }
                if (ext === '.py') {
                    return `python ${targetArg}`;
                }
            }
        } catch {
            // Fall through to package.json / directory detection
        }
    }

    try {
        const pkgPath = path.join(dir, 'package.json');
        if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            const scripts = (pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, string>;
            if (scripts.dev) return 'npm run dev';
            if (scripts.start) return 'npm start';
        }
    } catch {
        // Ignore malformed package.json
    }

    return null;
}

export function buildShilpi2DefaultTasks(instruction: string, activeFile?: string | null): ShilpiTaskStep[] {
    const targetName = activeFile ? activeFile.split(/[\\/]/).pop() || activeFile : 'workspace context';
    const rawUserPart = (instruction || '').split(/\[Active Editor \/ LSP Problems\]/i)[0] || '';
    const low = rawUserPart.toLowerCase();
    const isFix = /\b(error|errors|fix|bug|solve|debug|issue|broken|syntax|lint|repair|failing|crash)\b/.test(low);
    const isRun = !isFix && isRunProjectInstruction(rawUserPart);
    const isTest = !isFix && !isRun && /\b(test|tests|unit\s+test|spec|pytest|vitest|jest)\b/.test(low);

    if (isRun) {
        return [
            {
                id: 1,
                title: `Inspect ${targetName} & start configuration`,
                status: 'in_progress',
            },
            {
                id: 2,
                title: `Run ${targetName} in terminal`,
                status: 'pending',
            },
            {
                id: 3,
                title: 'Verify runtime output & summarize status',
                status: 'pending',
            },
        ];
    }

    if (isTest) {
        return [
            {
                id: 1,
                title: `Inspect ${targetName} & test configuration`,
                status: 'in_progress',
            },
            {
                id: 2,
                title: 'Run tests in terminal',
                status: 'pending',
            },
            {
                id: 3,
                title: 'Summarize test results',
                status: 'pending',
            },
        ];
    }

    return [
        {
            id: 1,
            title: isFix ? `Inspect ${targetName} & error diagnostics` : `Inspect ${targetName} & workspace context`,
            status: 'in_progress',
        },
        {
            id: 2,
            title: isFix ? `Fix issues in ${targetName}` : `Implement changes in ${targetName}`,
            status: 'pending',
        },
        {
            id: 3,
            title: 'Verify changes & summarize results',
            status: 'pending',
        },
    ];
}

export function advanceShilpi2Tasks(
    tasks: ShilpiTaskStep[],
    stage: 'inspecting' | 'editing' | 'verifying' | 'completed' | 'failed'
): ShilpiTaskStep[] {
    if (!tasks || tasks.length === 0) return tasks;
    return tasks.map((st, idx) => {
        if (stage === 'completed') {
            return { ...st, status: 'completed' };
        }
        if (stage === 'failed') {
            if (st.status === 'in_progress') return { ...st, status: 'failed' };
            return st;
        }
        if (stage === 'editing') {
            if (idx === 0) return { ...st, status: 'completed' };
            if (idx === 1) return { ...st, status: 'in_progress' };
            return st;
        }
        if (stage === 'verifying') {
            if (idx <= 1) return { ...st, status: 'completed' };
            if (idx === 2) return { ...st, status: 'in_progress' };
            return st;
        }
        return st;
    });
}

export interface Shilpi2ChangedFileSummary {
    name: string;
    is_new?: boolean;
    added: number;
    removed: number;
}

export function buildShilpi2GroundedSummary(
    modelProse: string,
    filesChanged: Shilpi2ChangedFileSummary[],
    stagedForReview = false
): string {
    const prose = String(modelProse || '').trim();
    if (!filesChanged || filesChanged.length === 0) {
        return prose || 'Done.';
    }

    const totalAdded = filesChanged.reduce((acc, f) => acc + (Number(f.added) || 0), 0);
    const totalRemoved = filesChanged.reduce((acc, f) => acc + (Number(f.removed) || 0), 0);
    const fileNoun = filesChanged.length === 1 ? 'file' : 'files';

    const lines: string[] = [];
    if (prose && !/^completed changes\.?$/i.test(prose)) {
        lines.push(prose);
    } else {
        const names = filesChanged.map((f) => `\`${f.name}\``).join(', ');
        lines.push(
            stagedForReview
                ? `Prepared ${names} for review (click **Accept all** below or **Accept** in the diff to apply).`
                : `Updated ${names} in your workspace.`
        );
    }

    if (!/\*\*what changed & how:\*\*/i.test(prose)) {
        lines.push('');
        lines.push('**What changed & how:**');
        for (const fc of filesChanged) {
            const verb = fc.is_new ? 'Created' : 'Updated';
            lines.push(`- ${verb} \`${fc.name}\` (\`+${fc.added} -${fc.removed}\`).`);
        }
        lines.push(`- **Total changes:** \`+${totalAdded} -${totalRemoved}\` lines across ${filesChanged.length} ${fileNoun}.`);
    }

    return lines.join('\n').trim();
}

export function isTightTpmProvider(providerID?: string): boolean {
    const low = (providerID || '').trim().toLowerCase();
    return low === 'groq';
}

export function estimateApproxTokens(text: string): number {
    return Math.ceil(String(text || '').length / 3.6);
}

export function isContinuationInstruction(text: string): boolean {
    return /^(continue|proceed|keep going|go on|next|resume|retry|finish|carry on|do it)[.!?\s]*$/i.test(
        String(text || '').trim()
    );
}

export interface OverflowRetryDecision {
    retryable: boolean;
    waitMs: number;
}

export function classifyOverflowRetryability(errStr: string): OverflowRetryDecision {
    const msg = String(errStr || '');
    if (!msg) return { retryable: false, waitMs: 0 };
    if (
        /limit:\s*0\b|requests?\s+per\s+day|\brpd\b|tokens?\s+per\s+day|\btpd\b|billing|insufficient_quota|invalid_api_key/i.test(
            msg
        )
    ) {
        return { retryable: false, waitMs: 0 };
    }
    if (/retry\s+in\s+(?:\d+h|\d+m)/i.test(msg)) {
        return { retryable: false, waitMs: 0 };
    }
    const shortDelayMatch = msg.match(/(?:retry|try\s+again)\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
    let waitMs = 0;
    if (shortDelayMatch) {
        const val = Number(shortDelayMatch[1]);
        const unit = shortDelayMatch[2].toLowerCase();
        waitMs = unit === 'ms' ? Math.ceil(val) : Math.ceil(val * 1000);
        if (waitMs > 8500) {
            return { retryable: false, waitMs };
        }
    }
    const isSizeOrTpm =
        /request too large|context.?overflow|context_length_exceeded|maximum context length|tokens?\s+per\s+minute|\btpm\b|reduce your message size|rate_limit_exceeded/i.test(
            msg
        );
    return {
        retryable: isSizeOrTpm,
        waitMs: Math.max(0, Math.min(8500, waitMs)),
    };
}

export interface CarryoverContextInput {
    instruction: string;
    previousSummary?: string;
    touchedFiles?: string[];
    ranCommands?: Array<{ command: string; exitCode?: number; output?: string }>;
    tasks?: Array<{ title: string; status: string }>;
    history?: Array<{ role: string; content: string }>;
    maxChars?: number;
}

export function buildCompactCarryoverPrompt(input: CarryoverContextInput): string {
    const sections: string[] = [];
    const cleanFiles = Array.from(new Set((input.touchedFiles || []).filter(Boolean))).slice(-6);
    if (cleanFiles.length > 0) {
        sections.push(`Files already touched: ${cleanFiles.join(', ')}`);
    }
    const tasks = (input.tasks || []).slice(0, 5);
    if (tasks.length > 0) {
        sections.push(
            'Task progress:\n' +
                tasks
                    .map((t) => `- [${t.status === 'completed' ? 'done' : t.status}] ${String(t.title || '').slice(0, 72)}`)
                    .join('\n')
        );
    }
    const cmds = (input.ranCommands || []).slice(-3);
    if (cmds.length > 0) {
        sections.push(
            'Recent commands:\n' +
                cmds
                    .map((c) => {
                        const snippet = String(c.output || '').replace(/\s+/g, ' ').trim().slice(0, 90);
                        return `- \`${String(c.command || '').slice(0, 60)}\` (exit ${c.exitCode ?? 0})${snippet ? `: ${snippet}` : ''}`;
                    })
                    .join('\n')
        );
    }
    if (input.previousSummary) {
        sections.push(`Prior summary: ${input.previousSummary.replace(/\s+/g, ' ').trim().slice(0, 260)}`);
    }
    const recentHist = (input.history || []).slice(-2);
    if (recentHist.length > 0) {
        sections.push(
            recentHist
                .map((h) => `${String(h.role || 'user').toUpperCase()}: ${String(h.content || '').replace(/\s+/g, ' ').trim().slice(0, 140)}`)
                .join('\n')
        );
    }
    const maxChars = input.maxChars ?? 1100;
    return sections.join('\n').slice(0, maxChars).trim();
}

export function isOpencodeOverflowOrRateError(errStr: string): boolean {
    return /request too large|context.?overflow|tokens per minute|\btpm\b|rate.?limit|rate_limit_exceeded|\b429\b/i.test(
        String(errStr || '')
    );
}

export function compactDiagnosticsForPrompt(
    rawDiagnostics: string,
    maxLines = 18,
    maxChars = 1400
): string {
    const lines = String(rawDiagnostics || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    if (lines.length === 0) return '';

    const hasErrOrWarn = lines.some((l) => /^\[(?:ERROR|WARN)/i.test(l));
    const filtered = hasErrOrWarn
        ? lines.filter((l) => !/^\[INFO\].*may be converted to an ES module/i.test(l))
        : lines;

    const rank = (line: string): number => {
        if (/^\[ERROR\]/i.test(line)) return 0;
        if (/^\[WARN/i.test(line)) return 1;
        return 2;
    };
    const sorted = [...filtered].sort((a, b) => rank(a) - rank(b)).slice(0, maxLines);
    const out: string[] = [];
    let total = 0;
    for (const line of sorted) {
        if (total + line.length + 1 > maxChars && out.length > 0) break;
        out.push(line);
        total += line.length + 1;
    }
    return out.join('\n');
}

export function getTightTpmOpencodeOverrides(): {
    agent: Record<string, any>;
    tools: Record<string, boolean>;
    lsp: boolean;
} {
    const allowedTools: Record<string, boolean> = {
        read: true,
        edit: true,
        write: true,
        bash: true,
        glob: true,
        grep: true,
        list: false,
        apply_patch: true,
        webfetch: false,
        websearch: false,
        codesearch: false,
        todowrite: true,
        todoread: true,
        task: false,
        question: false,
        skill: false,
        lsp: false,
    };
    return {
        agent: {
            build: {
                prompt:
                    'You are Shilpi 2 inside Sutra Code IDE with full bash/terminal and file tools. ' +
                    'Use provided complete file content directly instead of redundant read calls. ' +
                    'For multi-step tasks, call todowrite early with 2-5 short, concrete steps tailored specifically to the user request (not generic templates) and update each step in_progress -> completed as you work. ' +
                    'When running multiple tasks (setup/install, tests, dev server), you may run parallel bash calls or prefix `# tab: name` to open separate terminal tabs cleanly. ' +
                    'When asked to run/start/execute code or a project: inspect first, run/verify via bash (if starting a server in bash, stop temporary test child before finishing), only edit files if a real error prevents running, and report actual output. ' +
                    'When fixing bugs, avoid unescaped backticks ` or ${...} inside nested JS template literal <script> blocks, verify cleanly, and concisely explain why it happened, how you fixed it, and verification checks.',
                tools: allowedTools,
            },
            title: { disable: true },
            summary: { disable: true },
            compaction: { disable: true },
        },
        tools: allowedTools,
        lsp: false,
    };
}
