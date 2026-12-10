import { WorkflowItem, ExpressionContext } from './types';

/**
 * Sandboxed Expression Evaluator for Neural Universal Automation Platform.
 * Supports {{ $json.field }}, {{ $node["Node Name"].json.field }}, {{ $input.all() }}, etc.
 */

// Blocklist of disallowed identifiers in expressions
const FORBIDDEN_TOKENS = [
    'process',
    'require',
    'module',
    'global',
    'globalThis',
    'window',
    'document',
    '__proto__',
    'prototype',
    'constructor',
    'Function',
    'eval',
    'import',
    'setTimeout',
    'setInterval',
    'setImmediate'
];

/**
 * Checks whether an expression contains security violations.
 */
function isSafeExpression(code: string): boolean {
    // Check forbidden words as whole identifiers
    for (const token of FORBIDDEN_TOKENS) {
        const regex = new RegExp(`(^|[^a-zA-Z0-9_$])${token}([^a-zA-Z0-9_$]|$)`);
        if (regex.test(code)) {
            return false;
        }
    }
    return true;
}

/**
 * Creates the safe evaluation sandbox.
 */
function createSafeSandbox(context: ExpressionContext) {
    const helpers = {
        $toUpper: (str: any) => String(str ?? '').toUpperCase(),
        $toLower: (str: any) => String(str ?? '').toLowerCase(),
        $trim: (str: any) => String(str ?? '').trim(),
        $parseJson: (str: any) => {
            try { return JSON.parse(str); } catch { return null; }
        },
        $toJson: (obj: any) => JSON.stringify(obj),
        $length: (val: any) => {
            if (val == null) return 0;
            if (Array.isArray(val) || typeof val === 'string') return val.length;
            if (typeof val === 'object') return Object.keys(val).length;
            return 0;
        },
        $default: (val: any, fallback: any) => val ?? fallback
    };

    return {
        $json: context.$json,
        $input: context.$input,
        $node: context.$node,
        $env: context.$env,
        $workflow: context.$workflow,
        $execution: context.$execution,
        $now: context.$now,
        $today: context.$today,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Date,
        ...helpers
    };
}

/**
 * Evaluates a single JavaScript expression in the sandbox.
 */
export function evaluateCode(code: string, context: ExpressionContext): any {
    const trimmed = code.trim();
    if (!trimmed) return undefined;

    if (!isSafeExpression(trimmed)) {
        throw new Error(`Security Violation: Expression contains disallowed identifier.`);
    }

    const sandbox = createSafeSandbox(context);
    const keys = Object.keys(sandbox);
    const values = Object.values(sandbox);

    // Build shadowed function that explicitly hides globals
    const shadowed = FORBIDDEN_TOKENS.map(t => `var ${t} = undefined;`).join(' ');
    const wrappedCode = `"use strict"; ${shadowed} return (${trimmed});`;

    try {
        const fn = new Function(...keys, wrappedCode);
        return fn(...values);
    } catch (err: any) {
        throw new Error(`Expression evaluation error: ${err.message}`);
    }
}

/**
 * Resolves parameter values that may contain embedded `{{ ... }}` expressions.
 * If the string is purely `{{ expression }}`, returns the literal evaluated value (boolean, number, object).
 * If mixed text, interpolates strings: "Hello {{ $json.name }}".
 */
export function resolveValue(value: any, context: ExpressionContext): any {
    if (typeof value !== 'string') {
        if (Array.isArray(value)) {
            return value.map(item => resolveValue(item, context));
        }
        if (value && typeof value === 'object') {
            const resolvedObj: Record<string, any> = {};
            for (const [k, v] of Object.entries(value)) {
                resolvedObj[k] = resolveValue(v, context);
            }
            return resolvedObj;
        }
        return value;
    }

    const trimmed = value.trim();

    // Check if the string is purely a single `{{ expression }}`
    const singleExprMatch = trimmed.match(/^\{\{\s*([\s\S]+?)\s*\}\}$/);
    if (singleExprMatch) {
        try {
            return evaluateCode(singleExprMatch[1], context);
        } catch (err: any) {
            return `[Error: ${err.message}]`;
        }
    }

    // Otherwise, replace embedded expressions: "ID: {{ $json.id }} / Count: {{ $json.count }}"
    return value.replace(/\{\{\s*([\s\S]+?)\s*\}\}/g, (_, expr) => {
        try {
            const result = evaluateCode(expr, context);
            if (result === undefined || result === null) return '';
            if (typeof result === 'object') return JSON.stringify(result);
            return String(result);
        } catch (err: any) {
            return `[Error: ${err.message}]`;
        }
    });
}

/**
 * Builds an ExpressionContext for a node executing an item.
 */
export function buildExpressionContext(
    currentItem: WorkflowItem,
    itemIndex: number,
    allItems: WorkflowItem[],
    predecessorOutputs: Record<string, WorkflowItem[][]> = {},
    nodeNamesMap: Record<string, string> = {}, // nodeId -> nodeName
    env: Record<string, string> = {},
    workflowInfo: { id: string; name: string; version: number } = { id: 'wf', name: 'Workflow', version: 1 },
    executionInfo: { id: string; mode: string } = { id: 'exec_test', mode: 'manual' }
): ExpressionContext {
    const $node: Record<string, { json: Record<string, any>; all: () => WorkflowItem[] }> = {};

    for (const [nodeId, outputPorts] of Object.entries(predecessorOutputs)) {
        const nodeName = nodeNamesMap[nodeId] || nodeId;
        const mainItems = outputPorts[0] || [];
        const primaryJson = mainItems.length > 0 ? mainItems[0].json : {};

        const nodeAccessor = {
            json: primaryJson,
            all: () => mainItems
        };

        // Allow lookup by both name and id
        $node[nodeName] = nodeAccessor;
        if (nodeName !== nodeId) {
            $node[nodeId] = nodeAccessor;
        }
    }

    const now = new Date();

    return {
        $json: currentItem.json || {},
        $itemIndex: itemIndex,
        $input: {
            all: () => allItems,
            item: currentItem,
            first: () => allItems[0] || currentItem,
            last: () => allItems[allItems.length - 1] || currentItem
        },
        $node,
        $env: env,
        $workflow: workflowInfo,
        $execution: executionInfo,
        $now: now.toISOString(),
        $today: now.toISOString().split('T')[0]
    };
}

/**
 * Live preview evaluator for UI configuration panels.
 */
export function evaluatePreview(
    expressionText: string,
    sampleItem: WorkflowItem = { json: {} },
    predecessorOutputs: Record<string, WorkflowItem[]> = {}
): { value: any; error?: string } {
    try {
        const portsMap: Record<string, WorkflowItem[][]> = {};
        for (const [k, v] of Object.entries(predecessorOutputs)) {
            portsMap[k] = [v];
        }

        const ctx = buildExpressionContext(sampleItem, 0, [sampleItem], portsMap);
        const result = resolveValue(expressionText, ctx);
        return { value: result };
    } catch (err: any) {
        return { value: null, error: err.message };
    }
}
