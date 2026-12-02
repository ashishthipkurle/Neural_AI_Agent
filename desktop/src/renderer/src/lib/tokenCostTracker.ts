/**
 * Calibrated token & cost estimation helpers for both live LLM usage payloads
 * and local/provider fallback accounting (used in AgentPanel, CodeEditorView, and AgentManagerModal).
 */

export interface TokenUsageSummary {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    estimated: boolean;
}

/** Per-1M token USD pricing [inputUsdPer1M, outputUsdPer1M]. Local/free models map to [0, 0]. */
const MODEL_PRICING_USD_PER_1M: Array<{ match: RegExp; input: number; output: number }> = [
    { match: /:(?:cloud|free)$|-cloud$/i, input: 0, output: 0 },
    { match: /^ollama[:/]|^lm_studio[:/]|^local_custom[:/]|^(?:phi3|qwen2\.5|deepseek-coder|llava|codellama)/i, input: 0, output: 0 },
    { match: /gemini-3\.[78]-flash|gemini-3-flash|gemini-2\.5-flash-lite/i, input: 0.15, output: 0.6 },
    { match: /gemini-2\.5-flash|gemini-3\.5-flash|gemini-3\.6-flash|gemini-flash/i, input: 0.3, output: 2.5 },
    { match: /gemini-2\.5-pro|gemini-3\.1-pro|gemini-pro/i, input: 1.25, output: 10.0 },
    { match: /claude-opus-4/i, input: 15.0, output: 75.0 },
    { match: /claude-sonnet-4|claude-3-7-sonnet|claude-3-5-sonnet/i, input: 3.0, output: 15.0 },
    { match: /claude-3-5-haiku/i, input: 0.8, output: 4.0 },
    { match: /gpt-4\.1|gpt-4o(?!-mini)/i, input: 2.5, output: 10.0 },
    { match: /gpt-4o-mini|o4-mini|o3-mini/i, input: 0.15, output: 0.6 },
    { match: /deepseek-reasoner|deepseek-r1/i, input: 0.55, output: 2.19 },
    { match: /deepseek/i, input: 0.27, output: 1.1 },
    { match: /groq\//i, input: 0.2, output: 0.6 },
];

export function estimateTokens(text: string | undefined | null): number {
    const clean = String(text || '').trim();
    if (!clean) return 0;
    return Math.max(1, Math.ceil(clean.length / 4));
}

export function lookupModelPricing(modelId: string, isLocalHint = false): { input: number; output: number } {
    const raw = String(modelId || '').trim();
    if (!raw || raw === 'auto') return { input: 0, output: 0 };
    for (const row of MODEL_PRICING_USD_PER_1M) {
        if (row.match.test(raw)) return { input: row.input, output: row.output };
    }
    if (isLocalHint) return { input: 0, output: 0 };
    return { input: 0.5, output: 1.5 };
}

export function estimateModelCostUsd(
    modelId: string,
    inputTokens: number,
    outputTokens: number,
    explicitCostUsd?: number
): number {
    if (typeof explicitCostUsd === 'number' && Number.isFinite(explicitCostUsd) && explicitCostUsd >= 0) {
        return Number(explicitCostUsd.toFixed(6));
    }
    const pricing = lookupModelPricing(modelId);
    const total = (Math.max(0, inputTokens) / 1_000_000) * pricing.input + (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
    return Number(total.toFixed(6));
}

/**
 * Extract normalized token usage & cost from OpenAI/Anthropic/Gemini/OpenCode payloads,
 * or estimate from prompt/completion text when providers omit usage counts.
 */
export function computeRunTokenUsage(params: {
    modelId: string;
    promptText?: string;
    outputText?: string;
    rawUsage?: Record<string, any> | null;
    explicitCostUsd?: number;
}): TokenUsageSummary {
    const u = params.rawUsage || {};
    const parsedIn = Number(u.input ?? u.input_tokens ?? u.prompt_tokens ?? u.promptTokens);
    const parsedOut = Number(u.output ?? u.output_tokens ?? u.completion_tokens ?? u.completionTokens);
    const parsedTotal = Number(u.total ?? u.total_tokens ?? u.totalTokens);

    const hasExactCounts =
        (Number.isFinite(parsedIn) && parsedIn > 0) ||
        (Number.isFinite(parsedOut) && parsedOut > 0);

    const inputTokens = hasExactCounts && Number.isFinite(parsedIn) && parsedIn >= 0
        ? Math.round(parsedIn)
        : estimateTokens(params.promptText);
    const outputTokens = hasExactCounts && Number.isFinite(parsedOut) && parsedOut >= 0
        ? Math.round(parsedOut)
        : estimateTokens(params.outputText);
    const totalTokens =
        Number.isFinite(parsedTotal) && parsedTotal > 0
            ? Math.round(parsedTotal)
            : inputTokens + outputTokens;

    const estimatedCostUsd = estimateModelCostUsd(
        params.modelId,
        inputTokens,
        outputTokens,
        params.explicitCostUsd
    );

    return {
        inputTokens,
        outputTokens,
        totalTokens,
        estimatedCostUsd,
        estimated: !hasExactCounts,
    };
}

export function formatTokenCount(tokens: number): string {
    if (!tokens || tokens <= 0) return '0 tok';
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M tok`;
    if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k tok`;
    return `${tokens} tok`;
}

export function formatCostUsd(costUsd: number): string {
    if (!costUsd || costUsd <= 0) return '$0.00';
    if (costUsd < 0.0001) return '<$0.0001';
    if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
    return `$${costUsd.toFixed(3)}`;
}
