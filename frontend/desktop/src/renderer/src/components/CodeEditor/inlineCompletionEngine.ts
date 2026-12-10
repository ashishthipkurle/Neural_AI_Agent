/**
 * Phase L1 — Pure FIM Inline Completion Engine (windowing, LRU/TTL cache, debounce & cancellation).
 * Zero Monaco/DOM dependency so it is directly testable under Node.js.
 */

export interface FimWindow {
    prefix: string;
    suffix: string;
    cursorLine: number;
    cursorColumn: number;
}

export interface FimCompletionRequest {
    filePath?: string | null;
    fileContent: string;
    cursorLine: number;
    cursorColumn: number;
    language: string;
    modelName?: string | null;
}

export interface FimCacheEntry {
    text: string;
    createdAt: number;
}

export function extractFimWindow(
    fileContent: string,
    cursorLine: number,
    cursorColumn: number,
    maxPrefixLines = 30,
    maxSuffixLines = 10
): FimWindow {
    const raw = String(fileContent || '');
    const lines = raw.split(/\r?\n/);
    const lineIdx = Math.max(0, Math.min(Math.max(lines.length, 1) - 1, cursorLine - 1));
    const currentLine = lines[lineIdx] || '';
    const colIdx = Math.max(0, Math.min(currentLine.length, cursorColumn - 1));

    const prefixStart = Math.max(0, lineIdx - maxPrefixLines);
    const suffixEnd = Math.min(lines.length, lineIdx + 1 + maxSuffixLines);

    const prefixParts = [...lines.slice(prefixStart, lineIdx), currentLine.slice(0, colIdx)];
    const suffixParts = [currentLine.slice(colIdx), ...lines.slice(lineIdx + 1, suffixEnd)];

    return {
        prefix: prefixParts.join('\n').slice(-4000),
        suffix: suffixParts.join('\n').slice(0, 1500),
        cursorLine,
        cursorColumn,
    };
}

export function buildFimCacheKey(req: {
    filePath?: string | null;
    language: string;
    prefix: string;
    suffix: string;
    modelName?: string | null;
}): string {
    const tailPrefix = req.prefix.slice(-300);
    const headSuffix = req.suffix.slice(0, 150);
    return `${req.filePath || ''}::${req.language}::${req.modelName || 'auto'}::${tailPrefix}<<CURSOR>>${headSuffix}`;
}

export class FimCompletionCache {
    private readonly entries = new Map<string, FimCacheEntry>();
    private readonly maxEntries: number;
    private readonly ttlMs: number;

    constructor(maxEntries = 100, ttlMs = 120_000) {
        this.maxEntries = maxEntries;
        this.ttlMs = ttlMs;
    }

    get(key: string, nowMs = Date.now()): string | null {
        const entry = this.entries.get(key);
        if (!entry) return null;
        if (nowMs - entry.createdAt > this.ttlMs) {
            this.entries.delete(key);
            return null;
        }
        // Promote to most recently used
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.text;
    }

    set(key: string, text: string, nowMs = Date.now()): void {
        if (!text) return;
        if (this.entries.has(key)) {
            this.entries.delete(key);
        } else if (this.entries.size >= this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey !== undefined) {
                this.entries.delete(oldestKey);
            }
        }
        this.entries.set(key, { text, createdAt: nowMs });
    }

    clear(): void {
        this.entries.clear();
    }

    get size(): number {
        return this.entries.size;
    }
}

export type FimFetcher = (
    payload: {
        file_path?: string;
        file_content: string;
        prefix: string;
        suffix: string;
        cursor_line: number;
        cursor_column: number;
        language: string;
        model_name?: string;
    },
    signal: AbortSignal
) => Promise<string | null>;

export function createDefaultDaemonFimFetcher(
    endpointUrl?: string,
    options?: { localOllamaUrl?: string; preferLocalOllama?: boolean }
): FimFetcher {
    return async (payload, signal) => {
        const resolvedEndpoint = endpointUrl || `${(await import('../../lib/backendUrl')).getBackendBaseUrl()}/api/copilot/suggest`;
        if (options?.preferLocalOllama && options.localOllamaUrl) {
            const ollamaBase = options.localOllamaUrl.replace(/\/+$/, '');
            const prompt = `<|fim_prefix|>${payload.prefix}<|fim_suffix|>${payload.suffix}<|fim_middle|>`;
            const res = await fetch(`${ollamaBase}/api/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal,
                body: JSON.stringify({
                    model: payload.model_name || 'qwen2.5:1.5b',
                    prompt,
                    stream: false,
                    options: { temperature: 0.1, num_predict: 96, stop: ['\n\n', '```'] },
                }),
            });
            if (res.ok) {
                const data = await res.json();
                const txt = String(data?.response || '').replace(/^\n+|\n+$/g, '');
                if (txt) return txt;
            }
        }

        const response = await fetch(resolvedEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify(payload),
        });
        if (!response.ok) return null;
        const data = await response.json();
        const text = data?.suggestions?.[0]?.text;
        return typeof text === 'string' && text.length > 0 ? text : null;
    };
}

export interface DebouncedFimController {
    requestCompletion: (
        req: FimCompletionRequest,
        cancellationToken?: { isCancellationRequested: boolean; onCancellationRequested?: (cb: () => void) => any }
    ) => Promise<string | null>;
    cancelPending: () => void;
    cache: FimCompletionCache;
}

export function createDebouncedFimController(options: {
    fetcher: FimFetcher;
    debounceMs?: number;
    cache?: FimCompletionCache;
}): DebouncedFimController {
    const cache = options.cache || new FimCompletionCache();
    const debounceMs = options.debounceMs ?? 220;

    let activeSeq = 0;
    let activeTimer: ReturnType<typeof setTimeout> | null = null;
    let activeAbort: AbortController | null = null;
    let activeResolvePending: ((val: string | null) => void) | null = null;

    const cancelPending = () => {
        if (activeTimer !== null) {
            clearTimeout(activeTimer);
            activeTimer = null;
        }
        if (activeAbort) {
            activeAbort.abort();
            activeAbort = null;
        }
        if (activeResolvePending) {
            const resolveFn = activeResolvePending;
            activeResolvePending = null;
            resolveFn(null);
        }
    };

    const requestCompletion = async (
        req: FimCompletionRequest,
        cancellationToken?: { isCancellationRequested: boolean; onCancellationRequested?: (cb: () => void) => any }
    ): Promise<string | null> => {
        if (cancellationToken?.isCancellationRequested) return null;

        const win = extractFimWindow(req.fileContent, req.cursorLine, req.cursorColumn);
        const cacheKey = buildFimCacheKey({
            filePath: req.filePath,
            language: req.language,
            prefix: win.prefix,
            suffix: win.suffix,
            modelName: req.modelName,
        });

        const cached = cache.get(cacheKey);
        if (cached !== null) {
            cancelPending();
            return cached;
        }

        cancelPending();
        const mySeq = ++activeSeq;
        const abortCtrl = new AbortController();
        activeAbort = abortCtrl;

        return new Promise<string | null>((resolve) => {
            let settled = false;
            const finish = (val: string | null) => {
                if (settled) return;
                settled = true;
                if (activeResolvePending === finish) activeResolvePending = null;
                resolve(val);
            };
            activeResolvePending = finish;

            const tokenDisp = cancellationToken?.onCancellationRequested?.(() => {
                if (activeSeq === mySeq) {
                    cancelPending();
                } else {
                    abortCtrl.abort();
                    finish(null);
                }
            });

            activeTimer = setTimeout(async () => {
                activeTimer = null;
                if (mySeq !== activeSeq || cancellationToken?.isCancellationRequested || abortCtrl.signal.aborted) {
                    tokenDisp?.dispose?.();
                    finish(null);
                    return;
                }
                try {
                    const text = await options.fetcher(
                        {
                            file_path: req.filePath || undefined,
                            file_content: req.fileContent,
                            prefix: win.prefix,
                            suffix: win.suffix,
                            cursor_line: req.cursorLine,
                            cursor_column: req.cursorColumn,
                            language: req.language,
                            model_name: req.modelName || undefined,
                        },
                        abortCtrl.signal
                    );
                    tokenDisp?.dispose?.();
                    if (mySeq !== activeSeq || abortCtrl.signal.aborted || cancellationToken?.isCancellationRequested) {
                        finish(null);
                        return;
                    }
                    if (text) {
                        cache.set(cacheKey, text);
                        finish(text);
                    } else {
                        finish(null);
                    }
                } catch {
                    tokenDisp?.dispose?.();
                    finish(null);
                }
            }, debounceMs);
        });
    };

    return {
        requestCompletion,
        cancelPending,
        cache,
    };
}
