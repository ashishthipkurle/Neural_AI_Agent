import { WorkflowItem, ExpressionContext } from '../types';
import { resolveValue } from '../expression';

export interface HttpRequestParameters {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    url: string;
    headers?: Record<string, string>;
    queryParams?: Record<string, string>;
    bodyType?: 'none' | 'json' | 'raw' | 'form';
    body?: any;
    responseFormat?: 'json' | 'text';
    timeoutMs?: number;
    allowLocalhost?: boolean;
}

/**
 * SSRF Security Guard: Checks whether a URL targets dangerous private/local addresses.
 */
export function isSafeUrl(urlStr: string, allowLocalhost: boolean = false): { safe: boolean; reason?: string } {
    try {
        const parsed = new URL(urlStr);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
            return { safe: false, reason: `Disallowed protocol: ${parsed.protocol}` };
        }

        const hostname = parsed.hostname.toLowerCase();

        if (allowLocalhost) {
            return { safe: true };
        }

        // Loopback and internal names
        if (
            hostname === 'localhost' ||
            hostname === '127.0.0.1' ||
            hostname === '::1' ||
            hostname === '0.0.0.0' ||
            hostname.endsWith('.localhost') ||
            hostname.endsWith('.local')
        ) {
            return { safe: false, reason: `Access to localhost / loopback addresses is blocked by SSRF policy.` };
        }

        // Cloud metadata endpoints
        if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
            return { safe: false, reason: `Access to cloud metadata services is blocked.` };
        }

        // Private IP checks
        const ipv4Match = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
        if (ipv4Match) {
            const octets = ipv4Match.slice(1).map(Number);
            if (
                octets[0] === 10 ||
                (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
                (octets[0] === 192 && octets[1] === 168)
            ) {
                return { safe: false, reason: `Access to private network range (${hostname}) is blocked.` };
            }
        }

        return { safe: true };
    } catch (err: any) {
        return { safe: false, reason: `Invalid URL: ${err.message}` };
    }
}

/**
 * Parses raw cURL command into HttpRequestParameters.
 * Enables the "Paste a cURL, get a node" feature.
 */
export function parseCurl(curlCommand: string): Partial<HttpRequestParameters> {
    const clean = curlCommand.replace(/\\\r?\n/g, ' ').trim();
    if (!clean.toLowerCase().startsWith('curl')) {
        throw new Error('Command must begin with "curl"');
    }

    const result: Partial<HttpRequestParameters> = {
        method: 'GET',
        headers: {},
        bodyType: 'none'
    };

    // Extract URL (first token not starting with -)
    const urlMatch = clean.match(/(?:curl\s+)?(?:-X\s+\w+\s+)?['"]?(https?:\/\/[^\s'"]+)['"]?/i);
    if (urlMatch) {
        result.url = urlMatch[1];
    }

    // Extract Method (-X POST / --request POST)
    const methodMatch = clean.match(/(?:-X|--request)\s+['"]?([A-Z]+)['"]?/);
    if (methodMatch) {
        result.method = methodMatch[1] as any;
    }

    // Extract Headers (-H "Header: Value")
    const headerRegex = /(?:-H|--header)\s+['"]([^'"]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = headerRegex.exec(clean)) !== null) {
        const parts = match[1].split(':');
        if (parts.length >= 2) {
            const key = parts[0].trim();
            const val = parts.slice(1).join(':').trim();
            result.headers![key] = val;
        }
    }

    // Extract Data (-d '...' / --data '...')
    const dataMatch = clean.match(/(?:-d|--data|--data-raw)\s+['"]([\s\S]+?)['"](?:\s|$)/);
    if (dataMatch) {
        const rawData = dataMatch[1];
        if (!methodMatch) result.method = 'POST';

        try {
            result.body = JSON.parse(rawData);
            result.bodyType = 'json';
        } catch {
            result.body = rawData;
            result.bodyType = 'raw';
        }
    }

    return result;
}

/**
 * Executes the HTTP Request node against an array of input items.
 */
export async function executeHttpRequest(
    params: HttpRequestParameters,
    items: WorkflowItem[],
    contextBuilder: (item: WorkflowItem, index: number) => ExpressionContext,
    abortSignal?: AbortSignal
): Promise<WorkflowItem[][]> {
    const outputItems: WorkflowItem[] = [];

    // If no items passed into HTTP Request (e.g. starting node), create single synthetic item
    const runItems = items.length > 0 ? items : [{ json: {} }];

    for (let i = 0; i < runItems.length; i++) {
        if (abortSignal?.aborted) break;

        const item = runItems[i];
        const ctx = contextBuilder(item, i);

        // Resolve dynamic URL, query params, headers, and body with expressions
        const rawUrl = resolveValue(params.url, ctx);
        const resolvedMethod = (params.method || 'GET').toUpperCase();

        const ssrfCheck = isSafeUrl(rawUrl, params.allowLocalhost ?? true);
        if (!ssrfCheck.safe) {
            throw new Error(`SSRF Guard Blocked Request: ${ssrfCheck.reason}`);
        }

        const urlObj = new URL(rawUrl);

        // Append query params
        if (params.queryParams) {
            for (const [k, v] of Object.entries(params.queryParams)) {
                urlObj.searchParams.set(k, String(resolveValue(v, ctx)));
            }
        }

        const headers: Record<string, string> = {
            'User-Agent': 'Neural-Workflow-Engine/1.0'
        };

        if (params.headers) {
            for (const [k, v] of Object.entries(params.headers)) {
                headers[k] = String(resolveValue(v, ctx));
            }
        }

        let bodyPayload: any = undefined;
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(resolvedMethod)) {
            if (params.bodyType === 'json' || (params.body && typeof params.body === 'object')) {
                const resolvedBody = resolveValue(params.body, ctx);
                bodyPayload = JSON.stringify(resolvedBody);
                if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
            } else if (params.body) {
                bodyPayload = String(resolveValue(params.body, ctx));
            }
        }

        const controller = new AbortController();
        const timeoutMs = params.timeoutMs || 30000;
        const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

        const onParentAbort = () => controller.abort();
        abortSignal?.addEventListener('abort', onParentAbort);

        try {
            const response = await fetch(urlObj.toString(), {
                method: resolvedMethod,
                headers,
                body: bodyPayload,
                signal: controller.signal
            });

            clearTimeout(timeoutTimer);
            abortSignal?.removeEventListener('abort', onParentAbort);

            const status = response.status;
            const ok = response.ok;
            const contentType = response.headers.get('content-type') || '';

            let data: any;
            if (contentType.includes('application/json')) {
                try {
                    data = await response.json();
                } catch {
                    data = await response.text();
                }
            } else {
                data = await response.text();
                // Attempt JSON parse
                try { data = JSON.parse(data); } catch {}
            }

            if (!ok) {
                const errMsg = typeof data === 'object' ? JSON.stringify(data) : String(data);
                throw new Error(`HTTP ${status}: ${errMsg.slice(0, 300)}`);
            }

            // Normalise output into WorkflowItem
            if (Array.isArray(data)) {
                data.forEach(subItem => {
                    outputItems.push({
                        json: typeof subItem === 'object' && subItem !== null ? subItem : { data: subItem },
                        meta: { status, url: urlObj.toString() }
                    });
                });
            } else {
                outputItems.push({
                    json: typeof data === 'object' && data !== null ? data : { data },
                    meta: { status, url: urlObj.toString() }
                });
            }
        } catch (err: any) {
            clearTimeout(timeoutTimer);
            abortSignal?.removeEventListener('abort', onParentAbort);
            throw new Error(`HTTP Request failed (${resolvedMethod} ${urlObj}): ${err.message}`);
        }
    }

    return [outputItems]; // Output port 0 (main)
}
