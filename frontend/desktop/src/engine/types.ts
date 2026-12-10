/* =========================================================================
   NEURAL WORKFLOW AGENT — ENGINE CORE TYPES & SCHEMAS
   Universal Automation Platform (n8n / Zapier / Make class)
   ========================================================================= */

export type PortId = 'main' | 'true' | 'false' | 'error' | string;

export type OnErrorMode = 'stopWorkflow' | 'continueRegularOutput' | 'continueErrorOutput';

export interface RetryPolicy {
    maxTries: number;
    waitBetweenTriesMs: number;
}

export interface WorkflowItem {
    json: Record<string, any>;
    binary?: Record<string, {
        data: string; // base64 or text
        mimeType: string;
        fileName?: string;
        fileSize?: number;
    }>;
    meta?: Record<string, any>;
}

export interface WorkflowNodeDef {
    id: string;
    name: string; // User-facing unique label e.g. "Fetch Cat Fact", "Filter Active"
    type: string; // e.g. "neural.httpRequest", "neural.set", "neural.if", "neural.code"
    typeVersion: number;
    position: [number, number]; // [x, y]
    parameters: Record<string, any>;
    credentialRef?: string;
    retryPolicy?: RetryPolicy;
    onError?: OnErrorMode;
    disabled?: boolean;
    notes?: string;
}

export interface WorkflowEdgeDef {
    id: string;
    from: string; // Source Node ID
    fromPort: PortId; // Source output port ('main', 'true', 'false', 'error')
    to: string; // Target Node ID
    toPort: PortId; // Target input port ('main')
}

export interface WorkflowSettings {
    timezone?: string;
    executionTimeout?: number; // In seconds (default: 300)
    saveExecutionProgress?: boolean;
    errorWorkflow?: string;
    concurrencyLimit?: number;
}

export interface WorkflowDefinition {
    id: string;
    name: string;
    version: number;
    description?: string;
    active?: boolean;
    nodes: WorkflowNodeDef[];
    edges: WorkflowEdgeDef[];
    settings?: WorkflowSettings;
    createdAt?: string;
    updatedAt?: string;
}

/* =========================================================================
   EXECUTION & RUNTIME MODELS
   ========================================================================= */

export type ExecutionStatus = 'pending' | 'running' | 'success' | 'error' | 'aborted';

export interface NodeExecutionRecord {
    nodeId: string;
    nodeName: string;
    nodeType: string;
    status: 'running' | 'success' | 'error' | 'skipped';
    startedAt: string;
    finishedAt?: string;
    durationMs: number;
    inputItems: WorkflowItem[];
    outputItems: WorkflowItem[][]; // Output items per port (index 0 = main/true, index 1 = false/error)
    error?: {
        message: string;
        code?: string;
        stack?: string;
        details?: any;
    };
    retries?: number;
}

export interface WorkflowExecutionResult {
    id: string;
    workflowId: string;
    workflowName: string;
    status: ExecutionStatus;
    startedAt: string;
    finishedAt?: string;
    durationMs: number;
    triggerType: 'manual' | 'test' | 'schedule' | 'webhook';
    nodeExecutions: Record<string, NodeExecutionRecord>;
    executionOrder: string[];
    error?: {
        message: string;
        nodeId?: string;
    };
    logs: Array<{
        timestamp: string;
        level: 'run' | 'ok' | 'err' | 'warn' | 'info';
        nodeId?: string;
        message: string;
    }>;
}

/* =========================================================================
   EXPRESSION CONTEXT
   ========================================================================= */

export interface ExpressionContext {
    $json: Record<string, any>;
    $itemIndex?: number;
    $input: {
        all: () => WorkflowItem[];
        item: WorkflowItem;
        first: () => WorkflowItem;
        last: () => WorkflowItem;
    };
    $node: Record<string, {
        json: Record<string, any>;
        all: () => WorkflowItem[];
    }>;
    $env: Record<string, string>;
    $workflow: {
        id: string;
        name: string;
        version: number;
    };
    $execution: {
        id: string;
        mode: string;
    };
    $now: string;
    $today: string;
}
