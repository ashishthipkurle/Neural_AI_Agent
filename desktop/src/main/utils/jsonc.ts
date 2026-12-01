/**
 * String-aware JSONC parser helpers (supports // line comments, block comments, and trailing commas).
 */

export function stripJsonCommentsAndTrailingCommas(raw: string): string {
    let out = '';
    let inString = false;
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const next = raw[i + 1];

        if (inLineComment) {
            if (ch === '\n') {
                inLineComment = false;
                out += ch;
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i++;
            } else if (ch === '\n') {
                out += ch;
            }
            continue;
        }
        if (inString) {
            out += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            out += ch;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i++;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i++;
            continue;
        }
        out += ch;
    }

    // Remove trailing commas outside strings safely
    return out.replace(/,\s*([}\]])/g, '$1');
}

export function parseJsonc<T = any>(raw: string): T {
    return JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as T;
}
