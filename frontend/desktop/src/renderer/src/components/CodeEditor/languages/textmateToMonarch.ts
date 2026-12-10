import type * as MonacoType from 'monaco-editor';

export interface TextMateGrammarContribution {
    extensionId: string;
    language?: string;
    scopeName: string;
    grammarJson: Record<string, any>;
}

export interface ExtensionLanguageContribution {
    id: string;
    extensions?: string[];
    aliases?: string[];
    filenames?: string[];
    firstLine?: string;
    configurationJson?: Record<string, any> | null;
}

const SCOPE_TO_MONARCH_TOKEN: Array<[RegExp, string]> = [
    [/comment\.block|comment\.line|comment/i, 'comment'],
    [/string\.regexp|constant\.regexp/i, 'regexp'],
    [/string/i, 'string'],
    [/constant\.numeric/i, 'number'],
    [/constant\.language|constant\.character\.escape/i, 'constant'],
    [/constant/i, 'constant'],
    [/keyword\.operator/i, 'operator'],
    [/keyword\.control|keyword\.other|keyword/i, 'keyword'],
    [/storage\.type|storage\.modifier|storage/i, 'keyword'],
    [/entity\.name\.type|support\.type|entity\.other\.inherited-class/i, 'type'],
    [/entity\.name\.function|support\.function|meta\.function-call/i, 'identifier'],
    [/variable\.parameter|variable\.language|variable/i, 'variable'],
    [/entity\.name\.tag|punctuation\.definition\.tag/i, 'tag'],
    [/entity\.other\.attribute-name/i, 'attribute.name'],
    [/punctuation|delimiter/i, 'delimiter'],
    [/invalid/i, 'invalid'],
];

export function mapTextMateScopeToMonarchToken(scopeName?: string): string {
    if (!scopeName) return 'identifier';
    for (const [rx, token] of SCOPE_TO_MONARCH_TOKEN) {
        if (rx.test(scopeName)) return token;
    }
    return 'identifier';
}

function sanitizeOnigurumaRegex(rawPattern: string): RegExp | null {
    if (!rawPattern || typeof rawPattern !== 'string') return null;
    try {
        // Strip Oniguruma possessive quantifiers (*+, ++, ?+), atomic groups (?>...), and inline mode flags like (?i)/(?m)/(?x) cleanly when unsafe
        let cleaned = rawPattern
            .replace(/^\(\?[imsx-]+\)/g, '')
            .replace(/\(\?>/g, '(?:')
            .replace(/([*+?])\+/g, '$1')
            .replace(/\\G/g, '^')
            .replace(/\\A/g, '^')
            .replace(/\\z/g, '$');
        // Replace lookbehind variable-width or possessive patterns cautiously; validate with JS RegExp
        return new RegExp(cleaned);
    } catch {
        return null;
    }
}

/**
 * Convert a VS Code TextMate `.tmLanguage.json` definition into a Monaco Monarch language
 * definition (`IMonarchLanguage`) so extension-contributed languages receive rich client-side syntax highlighting.
 */
export function convertTextMateGrammarToMonarch(grammarJson: Record<string, any>): MonacoType.languages.IMonarchLanguage {
    const rootRules: Array<any> = [];
    const tokenizer: Record<string, Array<any>> = {
        root: rootRules,
        whitespace: [[/[ \t\r\n]+/, 'white']],
    };
    const repository = (grammarJson?.repository && typeof grammarJson.repository === 'object')
        ? grammarJson.repository as Record<string, any>
        : {};

    let stateCounter = 1;
    const visitedIncludes = new Set<string>();

    const compilePatterns = (patterns: any[], targetRules: Array<any>, depth = 0): void => {
        if (!Array.isArray(patterns) || depth > 8) return;
        for (const pat of patterns.slice(0, 120)) {
            if (!pat || typeof pat !== 'object') continue;
            if (typeof pat.include === 'string') {
                const inc = pat.include;
                if (inc === '$self' || inc === '$base') continue;
                const repoKey = inc.startsWith('#') ? inc.slice(1) : inc;
                if (repository[repoKey] && !visitedIncludes.has(`${depth}:${repoKey}`)) {
                    visitedIncludes.add(`${depth}:${repoKey}`);
                    const entry = repository[repoKey];
                    if (Array.isArray(entry.patterns)) {
                        compilePatterns(entry.patterns, targetRules, depth + 1);
                    } else {
                        compilePatterns([entry], targetRules, depth + 1);
                    }
                }
                continue;
            }

            if (typeof pat.match === 'string') {
                const rx = sanitizeOnigurumaRegex(pat.match);
                if (!rx) continue;
                const firstCaptureName = pat.captures && typeof pat.captures === 'object'
                    ? (Object.values(pat.captures)[0] as any)?.name
                    : undefined;
                const tok = mapTextMateScopeToMonarchToken(pat.name || firstCaptureName);
                targetRules.push([rx, tok]);
                continue;
            }

            if (typeof pat.begin === 'string' && typeof pat.end === 'string') {
                const beginRx = sanitizeOnigurumaRegex(pat.begin);
                const endRx = sanitizeOnigurumaRegex(pat.end);
                if (!beginRx || !endRx) continue;
                const token = mapTextMateScopeToMonarchToken(pat.contentName || pat.name);
                const stateName = `tm_state_${stateCounter++}`;
                const innerRules: Array<any> = [];
                innerRules.push([endRx, { token, next: '@pop' }]);
                if (Array.isArray(pat.patterns)) {
                    compilePatterns(pat.patterns, innerRules, depth + 1);
                }
                innerRules.push([/[^]/, token]);
                tokenizer[stateName] = innerRules;
                targetRules.push([beginRx, { token, next: `@${stateName}` }]);
                continue;
            }

            if (Array.isArray(pat.patterns)) {
                compilePatterns(pat.patterns, targetRules, depth + 1);
            }
        }
    };

    if (Array.isArray(grammarJson?.patterns)) {
        compilePatterns(grammarJson.patterns, rootRules, 0);
    }

    rootRules.push({ include: '@whitespace' });
    rootRules.push([/[a-zA-Z_][\w$-]*/, 'identifier']);
    rootRules.push([/\d+(?:\.\d+)?/, 'number']);
    rootRules.push([/[{}()[\]]/, '@brackets']);

    return {
        defaultToken: '',
        tokenPostfix: `.${String(grammarJson?.scopeName || 'tm').replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        tokenizer,
    };
}

/**
 * Convert a VS Code `language-configuration.json` object to a Monaco `LanguageConfiguration`.
 */
export function convertLanguageConfigToMonaco(cfg: Record<string, any> | null | undefined): MonacoType.languages.LanguageConfiguration {
    if (!cfg || typeof cfg !== 'object') return {};
    const out: MonacoType.languages.LanguageConfiguration = {};
    if (cfg.comments && typeof cfg.comments === 'object') {
        out.comments = {
            ...(typeof cfg.comments.lineComment === 'string' ? { lineComment: cfg.comments.lineComment } : {}),
            ...(Array.isArray(cfg.comments.blockComment) && cfg.comments.blockComment.length === 2
                ? { blockComment: [String(cfg.comments.blockComment[0]), String(cfg.comments.blockComment[1])] }
                : {}),
        };
    }
    if (Array.isArray(cfg.brackets)) {
        out.brackets = cfg.brackets
            .filter((b) => Array.isArray(b) && b.length === 2)
            .map((b) => [String(b[0]), String(b[1])]);
    }
    if (Array.isArray(cfg.autoClosingPairs)) {
        out.autoClosingPairs = cfg.autoClosingPairs.map((p: any) =>
            Array.isArray(p)
                ? { open: String(p[0]), close: String(p[1]) }
                : { open: String(p?.open || ''), close: String(p?.close || ''), ...(Array.isArray(p?.notIn) ? { notIn: p.notIn } : {}) }
        );
    }
    if (Array.isArray(cfg.surroundingPairs)) {
        out.surroundingPairs = cfg.surroundingPairs.map((p: any) =>
            Array.isArray(p)
                ? { open: String(p[0]), close: String(p[1]) }
                : { open: String(p?.open || ''), close: String(p?.close || '') }
        );
    }
    return out;
}
