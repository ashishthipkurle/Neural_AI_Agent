export interface ShellCommandRecord {
    command: string;
    cwd?: string;
    exitCode: number | null;
    startedAt: number;
    endedAt?: number;
    durationMs?: number;
}

export interface TerminalShellState {
    integrated: boolean;
    phase: 'idle' | 'prompt' | 'input' | 'executing';
    currentCwd?: string;
    runningCommand?: string;
    lastCommand?: string;
    lastExitCode: number | null;
    lastDurationMs?: number;
    history: ShellCommandRecord[];
}

export interface ParsedOscEvent {
    kind: 'prompt_start' | 'input_start' | 'command_execute' | 'command_finished' | 'command_line' | 'cwd' | 'unknown';
    exitCode?: number | null;
    commandLine?: string;
    cwd?: string;
    raw: string;
}

function decodeOscValue(raw: string): string {
    return raw.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function parseOscPayload(code: string, payload: string): ParsedOscEvent {
    const raw = `]${code};${payload}`;
    if (code === '7') {
        // OSC 7;file://host/path
        const match = /^file:\/\/[^/]*(\/.*)$/i.exec(payload.trim());
        const decoded = decodeURIComponent(match ? match[1] : payload.trim());
        const normalized = /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
        return { kind: 'cwd', cwd: normalized, raw };
    }

    const parts = payload.split(';');
    const op = (parts[0] || '').trim();
    if (op === 'A') return { kind: 'prompt_start', raw };
    if (op === 'B') return { kind: 'input_start', raw };
    if (op === 'C') return { kind: 'command_execute', raw };
    if (op === 'D') {
        const codePart = parts[1]?.trim();
        const exitCode = codePart !== undefined && codePart !== '' && !Number.isNaN(Number(codePart))
            ? Number(codePart)
            : null;
        return { kind: 'command_finished', exitCode, raw };
    }
    if (op === 'E') {
        const cmd = decodeOscValue(parts.slice(1).join(';').trim());
        return { kind: 'command_line', commandLine: cmd || undefined, raw };
    }
    if (op === 'P') {
        const prop = parts.slice(1).join(';');
        const cwdMatch = /^Cwd=(.+)$/i.exec(prop);
        if (cwdMatch) {
            return { kind: 'cwd', cwd: decodeOscValue(cwdMatch[1].trim()), raw };
        }
    }
    return { kind: 'unknown', raw };
}

export function parseTerminalOscSequences(
    chunk: string,
    carryBuffer = ''
): { events: ParsedOscEvent[]; restBuffer: string } {
    const combined = carryBuffer + chunk;
    const events: ParsedOscEvent[] = [];
    // Matches ESC ] (633|133|7) ; <payload> (BEL | ESC \)
    const oscRegex = /\x1b\](633|133|7);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
    let lastEnd = 0;
    let m: RegExpExecArray | null;
    while ((m = oscRegex.exec(combined)) !== null) {
        events.push(parseOscPayload(m[1], m[2]));
        lastEnd = oscRegex.lastIndex;
    }

    // Preserve trailing incomplete ESC ] sequence across PTY chunks
    let restBuffer = '';
    const tail = combined.slice(lastEnd);
    const trailingEsc = tail.lastIndexOf('\x1b]');
    if (trailingEsc >= 0 && tail.length - trailingEsc < 512) {
        restBuffer = tail.slice(trailingEsc);
    }

    return { events, restBuffer };
}

export function extractPassivePromptCwd(chunk: string): string | undefined {
    const clean = chunk
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
    const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        // PowerShell prompt: PS D:\path> or (base) PS D:\path>
        const psMatch = /(?:^|\s)PS\s+([A-Za-z]:\\[^>]*|\/[^>]*)>\s*$/i.exec(line);
        if (psMatch) return psMatch[1].trim();
        // CMD prompt: D:\path>
        const cmdMatch = /^([A-Za-z]:\\[^<>|"?*]*)>\s*$/.exec(line);
        if (cmdMatch) return cmdMatch[1].trim();
        // Unix bash/zsh prompt: user@host:/path$ or ~/path$
        const posixMatch = /[: ]((?:~|\/)[A-Za-z0-9_.\-/~ ]*)[#$%]\s*$/.exec(line);
        if (posixMatch) return posixMatch[1].trim();
    }
    return undefined;
}

export function createInitialShellState(initialCwd?: string): TerminalShellState {
    return {
        integrated: false,
        phase: 'idle',
        currentCwd: initialCwd || undefined,
        lastExitCode: null,
        history: [],
    };
}

export function createShellIntegrationTracker(initialCwd?: string) {
    let state: TerminalShellState = createInitialShellState(initialCwd);
    let carryBuffer = '';
    let activeStartAt: number | null = null;
    let pendingCommandText: string | undefined;

    return {
        feed(chunk: string, now = Date.now()): TerminalShellState {
            const { events, restBuffer } = parseTerminalOscSequences(chunk, carryBuffer);
            carryBuffer = restBuffer;

            for (const ev of events) {
                state = { ...state, integrated: true };
                if (ev.kind === 'prompt_start') {
                    state = { ...state, phase: 'prompt' };
                } else if (ev.kind === 'input_start') {
                    state = { ...state, phase: 'input' };
                } else if (ev.kind === 'command_line' && ev.commandLine) {
                    pendingCommandText = ev.commandLine;
                    state = { ...state, runningCommand: ev.commandLine };
                } else if (ev.kind === 'command_execute') {
                    activeStartAt = now;
                    state = {
                        ...state,
                        phase: 'executing',
                        runningCommand: pendingCommandText || state.runningCommand || '(command)',
                    };
                } else if (ev.kind === 'cwd' && ev.cwd) {
                    state = { ...state, currentCwd: ev.cwd };
                } else if (ev.kind === 'command_finished') {
                    const durationMs = activeStartAt ? Math.max(0, now - activeStartAt) : undefined;
                    const cmdName = state.runningCommand || pendingCommandText || state.lastCommand || 'command';
                    const rec: ShellCommandRecord = {
                        command: cmdName,
                        cwd: state.currentCwd,
                        exitCode: ev.exitCode ?? 0,
                        startedAt: activeStartAt || now,
                        endedAt: now,
                        durationMs,
                    };
                    state = {
                        ...state,
                        phase: 'idle',
                        runningCommand: undefined,
                        lastCommand: cmdName,
                        lastExitCode: ev.exitCode ?? 0,
                        lastDurationMs: durationMs,
                        history: [...state.history, rec].slice(-30),
                    };
                    activeStartAt = null;
                    pendingCommandText = undefined;
                }
            }

            if (events.length === 0 || !events.some((e) => e.kind === 'cwd')) {
                const passive = extractPassivePromptCwd(chunk);
                if (passive) {
                    state = { ...state, currentCwd: passive };
                }
            }

            return state;
        },
        getState(): TerminalShellState {
            return state;
        },
    };
}

export function getShellIntegrationSetupSnippet(shell: string): string {
    const low = (shell || '').toLowerCase();
    if (low === 'powershell' || low === 'pwsh') {
        return `function prompt { $code = $LASTEXITCODE; [Console]::Write("$([char]27)]633;D;$code$([char]7)$([char]27)]633;P;Cwd=$((Get-Location).Path)$([char]7)$([char]27)]633;A$([char]7)"); "PS $((Get-Location).Path)> $([char]27)]633;B$([char]7)" }`;
    }
    return `export PROMPT_COMMAND='ec=$?; printf "\\033]633;D;%s\\007\\033]633;P;Cwd=%s\\007\\033]633;A\\007" "$ec" "$PWD"'`;
}
