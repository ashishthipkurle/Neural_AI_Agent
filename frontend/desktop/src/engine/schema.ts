import {
    WorkflowDefinition,
    WorkflowNodeDef,
    WorkflowEdgeDef
} from './types';

export interface ValidationIssue {
    path: string;
    message: string;
    severity: 'error' | 'warning';
}

export interface ValidationResult {
    valid: boolean;
    issues: ValidationIssue[];
    sanitized?: WorkflowDefinition;
}

/**
 * Validates and sanitizes a complete workflow definition according to Neural universal schema.
 */
export function validateWorkflow(input: unknown): ValidationResult {
    const issues: ValidationIssue[] = [];

    if (!input || typeof input !== 'object') {
        return {
            valid: false,
            issues: [{ path: 'root', message: 'Workflow must be a valid JSON object', severity: 'error' }]
        };
    }

    const raw = input as Record<string, any>;

    // Required root properties
    if (!raw.id || typeof raw.id !== 'string') {
        issues.push({ path: 'id', message: 'Workflow must have a non-empty string id', severity: 'error' });
    }
    if (!raw.name || typeof raw.name !== 'string') {
        issues.push({ path: 'name', message: 'Workflow must have a non-empty string name', severity: 'error' });
    }

    const version = typeof raw.version === 'number' ? raw.version : 1;
    const nodes: WorkflowNodeDef[] = [];
    const edges: WorkflowEdgeDef[] = [];

    // Validate Nodes array
    if (!Array.isArray(raw.nodes)) {
        issues.push({ path: 'nodes', message: 'Workflow must have a nodes array', severity: 'error' });
    } else {
        const seenNodeIds = new Set<string>();
        const seenNodeNames = new Set<string>();

        raw.nodes.forEach((nodeRaw, idx) => {
            const path = `nodes[${idx}]`;
            if (!nodeRaw || typeof nodeRaw !== 'object') {
                issues.push({ path, message: 'Node must be an object', severity: 'error' });
                return;
            }

            const id = typeof nodeRaw.id === 'string' && nodeRaw.id.trim() ? nodeRaw.id.trim() : '';
            if (!id) {
                issues.push({ path: `${path}.id`, message: 'Node must have a valid string id', severity: 'error' });
            } else if (seenNodeIds.has(id)) {
                issues.push({ path: `${path}.id`, message: `Duplicate node id "${id}"`, severity: 'error' });
            } else {
                seenNodeIds.add(id);
            }

            const name = typeof nodeRaw.name === 'string' && nodeRaw.name.trim()
                ? nodeRaw.name.trim()
                : (typeof nodeRaw.label === 'string' ? nodeRaw.label.trim() : `Node ${idx + 1}`);

            if (seenNodeNames.has(name)) {
                issues.push({
                    path: `${path}.name`,
                    message: `Duplicate node name "${name}". Unique names are recommended for $node["${name}"] expression resolution.`,
                    severity: 'warning'
                });
            } else {
                seenNodeNames.add(name);
            }

            const type = typeof nodeRaw.type === 'string' ? nodeRaw.type : 'neural.set';
            const typeVersion = typeof nodeRaw.typeVersion === 'number' ? nodeRaw.typeVersion : 1;
            const position: [number, number] = Array.isArray(nodeRaw.position) && nodeRaw.position.length >= 2
                ? [Number(nodeRaw.position[0]) || 0, Number(nodeRaw.position[1]) || 0]
                : [Number(nodeRaw.x) || 0, Number(nodeRaw.y) || 0];

            const parameters = typeof nodeRaw.parameters === 'object' && nodeRaw.parameters !== null
                ? nodeRaw.parameters
                : (typeof nodeRaw.config === 'object' && nodeRaw.config !== null ? nodeRaw.config : {});

            nodes.push({
                id,
                name,
                type,
                typeVersion,
                position,
                parameters,
                credentialRef: typeof nodeRaw.credentialRef === 'string' ? nodeRaw.credentialRef : undefined,
                retryPolicy: nodeRaw.retryPolicy && typeof nodeRaw.retryPolicy === 'object'
                    ? {
                        maxTries: Math.max(1, Math.min(10, Number(nodeRaw.retryPolicy.maxTries) || 3)),
                        waitBetweenTriesMs: Math.max(100, Number(nodeRaw.retryPolicy.waitBetweenTriesMs) || 1000)
                    }
                    : undefined,
                onError: ['stopWorkflow', 'continueRegularOutput', 'continueErrorOutput'].includes(nodeRaw.onError)
                    ? nodeRaw.onError
                    : 'stopWorkflow',
                disabled: Boolean(nodeRaw.disabled),
                notes: typeof nodeRaw.notes === 'string' ? nodeRaw.notes : undefined
            });
        });
    }

    // Validate Edges array
    if (!Array.isArray(raw.edges)) {
        issues.push({ path: 'edges', message: 'Workflow must have an edges array', severity: 'error' });
    } else {
        const nodeIds = new Set(nodes.map(n => n.id));
        const edgeKeys = new Set<string>();

        raw.edges.forEach((edgeRaw, idx) => {
            const path = `edges[${idx}]`;
            if (!edgeRaw || typeof edgeRaw !== 'object') {
                issues.push({ path, message: 'Edge must be an object', severity: 'error' });
                return;
            }

            const id = typeof edgeRaw.id === 'string' && edgeRaw.id.trim() ? edgeRaw.id.trim() : `e-${idx}`;
            const from = typeof edgeRaw.from === 'string' ? edgeRaw.from : '';
            const to = typeof edgeRaw.to === 'string' ? edgeRaw.to : '';
            const fromPort = typeof edgeRaw.fromPort === 'string' ? edgeRaw.fromPort : 'main';
            const toPort = typeof edgeRaw.toPort === 'string' ? edgeRaw.toPort : 'main';

            if (!nodeIds.has(from)) {
                issues.push({ path: `${path}.from`, message: `Source node "${from}" not found in nodes`, severity: 'error' });
            }
            if (!nodeIds.has(to)) {
                issues.push({ path: `${path}.to`, message: `Target node "${to}" not found in nodes`, severity: 'error' });
            }
            if (from === to && from) {
                issues.push({ path, message: `Edge cannot connect node "${from}" to itself (self-loop)`, severity: 'error' });
            }

            const edgeKey = `${from}:${fromPort}->${to}:${toPort}`;
            if (edgeKeys.has(edgeKey)) {
                issues.push({ path, message: `Duplicate edge "${edgeKey}"`, severity: 'warning' });
            } else {
                edgeKeys.add(edgeKey);
                edges.push({ id, from, fromPort, to, toPort });
            }
        });
    }

    // Cycle detection using DFS
    const hasCycle = detectCycle(nodes.map(n => n.id), edges);
    if (hasCycle) {
        issues.push({
            path: 'edges',
            message: 'Workflow contains a cycle/loop. The execution engine requires an explicit Loop Over Items node for iterative flows.',
            severity: 'warning'
        });
    }

    const hasErrors = issues.some(i => i.severity === 'error');

    const sanitized: WorkflowDefinition = {
        id: String(raw.id || 'wf_unnamed'),
        name: String(raw.name || 'Untitled Workflow'),
        version,
        description: typeof raw.description === 'string' ? raw.description : '',
        active: Boolean(raw.active),
        nodes,
        edges,
        settings: {
            timezone: raw.settings?.timezone || 'UTC',
            executionTimeout: Number(raw.settings?.executionTimeout) || 300,
            saveExecutionProgress: Boolean(raw.settings?.saveExecutionProgress ?? true),
            errorWorkflow: raw.settings?.errorWorkflow,
            concurrencyLimit: Number(raw.settings?.concurrencyLimit) || 10
        },
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    return {
        valid: !hasErrors,
        issues,
        sanitized
    };
}

/**
 * Standard DFS cycle check
 */
function detectCycle(nodeIds: string[], edges: WorkflowEdgeDef[]): boolean {
    const adj = new Map<string, string[]>();
    nodeIds.forEach(id => adj.set(id, []));
    edges.forEach(e => {
        if (adj.has(e.from)) adj.get(e.from)!.push(e.to);
    });

    const visited = new Set<string>();
    const recStack = new Set<string>();

    function dfs(u: string): boolean {
        visited.add(u);
        recStack.add(u);

        const neighbors = adj.get(u) || [];
        for (const v of neighbors) {
            if (!visited.has(v)) {
                if (dfs(v)) return true;
            } else if (recStack.has(v)) {
                return true;
            }
        }

        recStack.delete(u);
        return false;
    }

    for (const id of nodeIds) {
        if (!visited.has(id)) {
            if (dfs(id)) return true;
        }
    }

    return false;
}
