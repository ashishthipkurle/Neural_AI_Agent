/**
 * Pure error-formatting, health-classification, and special provider-alias
 * helpers for Shilpi 2 (`opencode.ipc.ts`). Kept cleanly separated for unit testing.
 */

export interface OpencodeErrorDetails {
    summary: string;
    codes: string[];
}

export function extractErrorCauseChain(err: unknown, maxDepth = 4): OpencodeErrorDetails {
    const messages: string[] = [];
    const codes: string[] = [];
    let cur: any = err;
    const seen = new Set<any>();

    for (let depth = 0; cur && depth < maxDepth && !seen.has(cur); depth++) {
        seen.add(cur);
        const code = typeof cur?.code === 'string' ? cur.code.trim() : '';
        if (code && !codes.includes(code)) {
            codes.push(code);
        }
        const msg = typeof cur === 'string'
            ? cur.trim()
            : typeof cur?.message === 'string'
                ? cur.message.trim()
                : '';
        if (msg && !messages.includes(msg)) {
            messages.push(msg);
        }
        cur = cur?.cause ?? cur?.error;
    }

    const summary = messages.join(' -> ') || String(err || 'Unknown Shilpi 2 error');
    return { summary, codes };
}

export function isLocalServerConnectionFailure(err: unknown): boolean {
    const { summary, codes } = extractErrorCauseChain(err);
    const hasLocalSocketCode = codes.some((c) =>
        /^(ECONNREFUSED|ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED|UND_ERR_CONNECT_TIMEOUT)$/i.test(c)
    );
    if (hasLocalSocketCode) return true;
    return /\bfetch\s*failed\b/i.test(summary) || /econnrefused|socket hang up|connection refused/i.test(summary);
}

export function isOpencodeFallbackWorthyError(message: string): boolean {
    return /does not support tools|tool.*not support|more system memory|insufficient memory|unexpected server error|unknown.?error|server error|model not found|provider.*error|not found|404|connect|refused|econn|enotfound|etimedout|fetch\s*failed|rate limit|tokens per minute|\btpm\b|too large|request entity/i.test(
        String(message || '')
    );
}

export function formatOpencodeRunError(
    err: unknown,
    opts?: {
        recentLogs?: string[];
        serverUrl?: string | null;
        modelLabel?: string;
        sandboxNetworkOff?: boolean;
    }
): string {
    const { summary, codes } = extractErrorCauseChain(err);
    const codeSuffix = codes.length > 0 ? ` [${codes.join(', ')}]` : '';
    let base = summary;
    if (/^fetch\s*failed$/i.test(base) && codes.length > 0) {
        base = `fetch failed${codeSuffix}`;
    } else if (codes.length > 0 && !base.includes(codes[0])) {
        base = `${base}${codeSuffix}`;
    }

    if (/fetch\s*failed|econnrefused|enotfound|etimedout|socket hang up/i.test(base)) {
        const hints: string[] = [];
        if (opts?.sandboxNetworkOff) {
            hints.push('Network access is disabled in Security Sandbox settings');
        }
        if (opts?.modelLabel) {
            hints.push(`model=${opts.modelLabel}`);
        }
        if (opts?.serverUrl) {
            hints.push(`local server=${opts.serverUrl}`);
        }
        const errLogs = (opts?.recentLogs || [])
            .filter((l) => /ERROR|error=|failed|ModelNotFound|ECONN|ENOTFOUND|401|403|429/i.test(l))
            .slice(-2);
        if (errLogs.length > 0) {
            hints.push(`logs: ${errLogs.join(' | ').slice(0, 220)}`);
        } else if (!opts?.sandboxNetworkOff) {
            hints.push('Check network connectivity, provider API key/base URL in LLM Settings, or retry');
        }
        return `${base} (${hints.join('; ')})`;
    }

    if (/unexpected server error|session.*not found|messagedecodeerror|unknown.?error/i.test(base)) {
        const errLogs = (opts?.recentLogs || [])
            .filter((l) => /ERROR|error=|failed|ModelNotFound/i.test(l))
            .slice(-3);
        if (errLogs.length > 0) {
            return `${base} (${errLogs.join(' | ').slice(0, 260)})`;
        }
    }

    if (/tokens?\s+per\s+minute|\btpm\b|limit\s+8000|request\s+too\s+large/i.test(base)) {
        return `${base} (Groq free tier 8,000 tokens/min per-request limit — not exhausted credits. Retry in a compact session or switch to Gemini 3.8 Flash, Qwen, or Ollama.)`;
    }

    return base;
}

const KNOWN_GROQ_SLASH_MODELS = [
    /^openai\/gpt-oss-/i,
    /^qwen\/qwen3-32b$/i,
    /^meta-llama\//i,
    /^moonshotai\//i,
];

export function resolveKnownSlashProviderAlias(
    rawModel: string,
    overrideProvider: string | undefined,
    settings: { openaiKey?: string; groqKey?: string; openrouterKey?: string }
): { providerID: string; modelID: string } | null {
    const clean = String(rawModel || '').trim();
    if (!clean || (overrideProvider && overrideProvider !== 'auto')) return null;

    if (KNOWN_GROQ_SLASH_MODELS.some((rx) => rx.test(clean))) {
        if (settings.groqKey?.trim()) {
            return { providerID: 'groq', modelID: clean };
        }
        if (settings.openrouterKey?.trim() && !settings.openaiKey?.trim()) {
            return { providerID: 'openrouter', modelID: clean };
        }
    }
    return null;
}
