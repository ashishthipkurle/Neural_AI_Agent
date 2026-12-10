import type { WorkflowNode, WorkflowEdge, SavedWorkflow, WorkflowRun, ToolCard } from './types.ts';
import { TOOL_CARDS } from './types.ts';

import { getBackendBaseUrl, backendWsUrl } from '../../lib/backendUrl.ts';

/* =========================================================================
   REST API CLIENT
   ========================================================================= */

export const workflowApi = {
    async create(name: string, nodes: WorkflowNode[], edges: WorkflowEdge[], description = '', config = {}) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, nodes, edges, description, config }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async list(): Promise<{ status: string; workflows: SavedWorkflow[] }> {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow`);
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async get(id: string): Promise<{ workflow: SavedWorkflow }> {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async update(id: string, name: string, nodes: WorkflowNode[], edges: WorkflowEdge[], description = '', config = {}) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, nodes, edges, description, config }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async delete(id: string) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async run(id: string, triggerData = {}) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trigger_data: triggerData }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async runInline(nodes: WorkflowNode[], edges: WorkflowEdge[], config = {}) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/run-inline`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nodes, edges, config }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async getRuns(id: string): Promise<{ status: string; runs: WorkflowRun[] }> {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}/runs`);
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async setSchedule(id: string, cronExpression: string) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}/schedule`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cron_expression: cronExpression }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async removeSchedule(id: string) {
        const res = await fetch(`${getBackendBaseUrl()}/api/workflow/${id}/schedule`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    },

    async isBackendHealthy(): Promise<boolean> {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 1200);
            const res = await fetch(`${getBackendBaseUrl()}/api/workflow`, { signal: controller.signal });
            clearTimeout(timer);
            return res.ok;
        } catch {
            return false;
        }
    }
};

/* =========================================================================
   WEBSOCKET EVENT SUBSCRIBER
   ========================================================================= */

export type WorkflowWsCallback = (event: {
    type: 'workflow_node_status' | 'workflow_run_start' | 'workflow_run_complete';
    node_id?: string;
    status?: string;
    output?: string;
    label?: string;
    node_count?: number;
    workflow_id?: string;
    run_id?: string;
    elapsed_seconds?: number;
}) => void;

export function connectWorkflowWebSocket(onEvent: WorkflowWsCallback): () => void {
    let ws: WebSocket | null = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;
    let isDisposed = false;

    function connect() {
        if (isDisposed) return;
        try {
            ws = new WebSocket(backendWsUrl('/api/ws'));
            ws.onmessage = (e) => {
                try {
                    const data = JSON.parse(e.data);
                    if (data && data.type && data.type.startsWith('workflow_')) {
                        onEvent(data);
                    }
                } catch {
                    // Ignore non-json or other events
                }
            };
            ws.onerror = () => {
                ws?.close();
            };
            ws.onclose = () => {
                if (!isDisposed) {
                    reconnectTimeout = setTimeout(connect, 4000);
                }
            };
        } catch {
            if (!isDisposed) {
                reconnectTimeout = setTimeout(connect, 4000);
            }
        }
    }

    connect();

    return () => {
        isDisposed = true;
        if (reconnectTimeout) clearTimeout(reconnectTimeout);
        if (ws) {
            try { ws.close(); } catch {}
        }
    };
}

/* =========================================================================
   TEXT TO GRAPH PLANNER (AI + LOCAL FALLBACK)
   ========================================================================= */

export interface PlannedGraphResult {
    success: boolean;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    summary: string;
    source: 'ai' | 'local_nlp';
}

const INTENT_RULES: Array<{
    keywords: string[];
    toolId: string;
    label: string;
    defaultConfig?: Record<string, any>;
}> = [
    { keywords: ['morning', 'daily', 'every day', 'cron', 'schedule', 'timer', 'repeat', 'hourly', 'every week', 'at 9'], toolId: 'trigger_cron', label: 'Daily Schedule', defaultConfig: { cron_expression: '0 9 * * *' } },
    { keywords: ['when', 'event', 'webhook', 'trigger', 'on change', 'push'], toolId: 'trigger_event', label: 'On Event', defaultConfig: { event_type: 'manual' } },
    { keywords: ['read email', 'check email', 'inbox', 'fetch mail', 'emails', 'unread mail'], toolId: 'email_read', label: 'Read Emails', defaultConfig: { folder: 'INBOX', max_emails: 5 } },
    { keywords: ['send email', 'reply', 'forward email', 'email to', 'mail summary'], toolId: 'email_send', label: 'Send Email', defaultConfig: { to: 'team@example.com', subject: 'Automated Briefing' } },
    { keywords: ['create task', 'add task', 'todo', 'task from', 'issue', 'jira'], toolId: 'task_create', label: 'Create Task', defaultConfig: { title: 'Workflow Action Item', priority: 'medium' } },
    { keywords: ['update task', 'complete task', 'mark task', 'close task'], toolId: 'task_update', label: 'Update Task', defaultConfig: { status: 'completed' } },
    { keywords: ['calendar event', 'book meeting', 'create event', 'schedule call'], toolId: 'calendar_event', label: 'Create Event', defaultConfig: { title: 'Sync Call', duration_minutes: 30 } },
    { keywords: ['check calendar', 'check schedule', 'free time', 'agenda'], toolId: 'calendar_check', label: 'Check Schedule', defaultConfig: { days_ahead: 1 } },
    { keywords: ['web search', 'search google', 'look up', 'find online', 'search web', 'query'], toolId: 'web_search', label: 'Web Search', defaultConfig: { query: 'AI developments' } },
    { keywords: ['scrape', 'crawl', 'extract url', 'fetch page', 'scrape site'], toolId: 'web_scrape', label: 'Scrape Page', defaultConfig: { url: 'https://news.ycombinator.com' } },
    { keywords: ['read file', 'load file', 'open file', 'import json'], toolId: 'file_read', label: 'Read File', defaultConfig: { path: 'notes.md' } },
    { keywords: ['write file', 'save file', 'export file', 'write to disk', 'save output'], toolId: 'file_write', label: 'Write File', defaultConfig: { path: 'output.txt' } },
    { keywords: ['notify', 'alert', 'notification', 'send alert', 'toast', 'ping'], toolId: 'notify', label: 'Send Alert', defaultConfig: { title: 'Workflow Completed' } },
    { keywords: ['if', 'condition', 'branch', 'filter', 'check if'], toolId: 'condition', label: 'If / Else', defaultConfig: { field: 'success', operator: 'equals', value: 'true' } },
    { keywords: ['wait', 'delay', 'pause', 'sleep'], toolId: 'delay', label: 'Wait / Delay', defaultConfig: { seconds: 3 } },
    { keywords: ['summarize', 'analyze', 'synthesize', 'ai agent', 'think', 'extract key points', 'summarise'], toolId: 'agent_general', label: 'AI Summarize', defaultConfig: { prompt: 'Summarize incoming data succinctly' } },
    { keywords: ['write code', 'refactor', 'code agent', 'generate script', 'typescript'], toolId: 'agent_coder', label: 'Code Agent', defaultConfig: { prompt: 'Generate automation script' } },
    { keywords: ['trade', 'market', 'stock', 'ticker', 'crypto', 'crypto signal'], toolId: 'agent_trader', label: 'Trading Agent', defaultConfig: { symbol: 'AAPL', action: 'analyze' } },
];

export function buildLocalGraphFromDescription(
    description: string,
    viewportOrigin: { x: number; y: number } = { x: 140, y: 140 }
): PlannedGraphResult {
    const text = description.toLowerCase();
    const matchedCards: Array<{ tool: ToolCard; customLabel?: string; config?: Record<string, any> }> = [];

    // Match rules
    for (const rule of INTENT_RULES) {
        const hasMatch = rule.keywords.some(kw => text.includes(kw));
        if (hasMatch) {
            const tool = TOOL_CARDS.find(t => t.id === rule.toolId);
            if (tool && !matchedCards.some(m => m.tool.id === tool.id)) {
                matchedCards.push({
                    tool,
                    customLabel: rule.label,
                    config: rule.defaultConfig
                });
            }
        }
    }

    // If no trigger was matched, check if an explicit trigger makes sense
    const hasTrigger = matchedCards.some(m => m.tool.type === 'trigger');
    if (!hasTrigger) {
        if (text.includes('every') || text.includes('daily') || text.includes('schedule') || text.includes('cron')) {
            const cronTool = TOOL_CARDS.find(t => t.id === 'trigger_cron')!;
            matchedCards.unshift({ tool: cronTool, customLabel: 'Schedule', config: { cron_expression: '0 9 * * *' } });
        } else {
            const eventTool = TOOL_CARDS.find(t => t.id === 'trigger_event')!;
            matchedCards.unshift({ tool: eventTool, customLabel: 'On Event', config: { event_type: 'manual' } });
        }
    }

    // If only a trigger was matched, add a helpful AI agent step and a notify step
    if (matchedCards.length === 1 && matchedCards[0].tool.type === 'trigger') {
        const agentTool = TOOL_CARDS.find(t => t.id === 'agent_general')!;
        const notifyTool = TOOL_CARDS.find(t => t.id === 'notify')!;
        matchedCards.push({ tool: agentTool, customLabel: 'Process Request' });
        matchedCards.push({ tool: notifyTool, customLabel: 'Send Alert' });
    }

    // Auto-layout left to right
    const nodes: WorkflowNode[] = [];
    const edges: WorkflowEdge[] = [];
    const spacingX = 240;
    const spacingY = 90;
    const maxCols = 4;

    matchedCards.forEach((item, index) => {
        const col = index % maxCols;
        const row = Math.floor(index / maxCols);
        const nodeId = `node-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`;

        nodes.push({
            id: nodeId,
            type: item.tool.type,
            label: item.customLabel || item.tool.label,
            subtitle: item.tool.subtitle,
            icon: item.tool.icon,
            tool_id: item.tool.id,
            category: item.tool.category,
            x: Math.round(viewportOrigin.x + col * spacingX),
            y: Math.round(viewportOrigin.y + row * spacingY),
            color: item.tool.color,
            status: 'idle',
            config: { ...(item.tool.defaultConfig || {}), ...(item.config || {}) }
        });
    });

    // Wire sequential edges
    for (let i = 0; i < nodes.length - 1; i++) {
        edges.push({
            id: `edge-${Date.now()}-${i}`,
            from: nodes[i].id,
            to: nodes[i + 1].id,
            fromPort: 'out',
            toPort: 'in'
        });
    }

    const summary = nodes.map(n => n.label).join(' → ');

    return {
        success: true,
        nodes,
        edges,
        summary,
        source: 'local_nlp'
    };
}

export async function requestAIGraphProposal(
    prompt: string,
    viewportOrigin: { x: number; y: number } = { x: 140, y: 140 }
): Promise<PlannedGraphResult> {
    try {
        const systemPrompt = `You are an AI workflow architect for the Neural desktop app.
Given a user prompt, return a valid JSON array of sequential steps choosing from these tool_ids:
trigger_cron, trigger_event, email_read, email_send, task_create, task_update, calendar_event, calendar_check, web_search, web_scrape, file_read, file_write, notify, condition, delay, agent_general, agent_coder, agent_trader.

Format:
\`\`\`json
[
  {"tool_id": "trigger_cron", "label": "Every Morning", "config": {"cron_expression": "0 9 * * *"}},
  {"tool_id": "email_read", "label": "Read Inbox", "config": {"max_emails": 5}},
  {"tool_id": "agent_general", "label": "Summarize Briefing", "config": {"prompt": "Summarize emails"}},
  {"tool_id": "notify", "label": "Send Toast Alert", "config": {"title": "Daily Briefing Ready"}}
]
\`\`\``;

        const res = await fetch(`${getBackendBaseUrl()}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: `${systemPrompt}\n\nUser workflow request: "${prompt}"` }),
            signal: AbortSignal.timeout(6000)
        });

        if (res.ok) {
            const data = await res.json();
            const responseText = data.response || '';
            const match = responseText.match(/\[\s*\{[\s\S]*\}\s*\]/);
            if (match) {
                const parsed = JSON.parse(match[0]);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    const nodes: WorkflowNode[] = [];
                    const edges: WorkflowEdge[] = [];
                    const spacingX = 240;
                    const maxCols = 4;

                    parsed.forEach((step: any, i: number) => {
                        const tool = TOOL_CARDS.find(t => t.id === step.tool_id) || TOOL_CARDS[0];
                        const col = i % maxCols;
                        const row = Math.floor(i / maxCols);
                        const nodeId = `ai-node-${Date.now()}-${i}`;

                        nodes.push({
                            id: nodeId,
                            type: tool.type,
                            label: step.label || tool.label,
                            subtitle: tool.subtitle,
                            icon: tool.icon,
                            tool_id: tool.id,
                            category: tool.category,
                            x: Math.round(viewportOrigin.x + col * spacingX),
                            y: Math.round(viewportOrigin.y + row * 90),
                            color: tool.color,
                            status: 'idle',
                            config: { ...(tool.defaultConfig || {}), ...(step.config || {}) }
                        });
                    });

                    for (let i = 0; i < nodes.length - 1; i++) {
                        edges.push({
                            id: `ai-edge-${Date.now()}-${i}`,
                            from: nodes[i].id,
                            to: nodes[i + 1].id,
                            fromPort: 'out',
                            toPort: 'in'
                        });
                    }

                    return {
                        success: true,
                        nodes,
                        edges,
                        summary: nodes.map(n => n.label).join(' → '),
                        source: 'ai'
                    };
                }
            }
        }
    } catch {
        // Fall back to local NLP
    }

    return buildLocalGraphFromDescription(prompt, viewportOrigin);
}

/* =========================================================================
   CLIENT-SIDE EXECUTION SIMULATOR (DRY-RUN / OFFLINE RUNNER)
   ========================================================================= */

export interface SimulationCallbacks {
    onNodeStart: (nodeId: string, label: string) => void;
    onNodeComplete: (nodeId: string, label: string, output: string) => void;
    onNodeError: (nodeId: string, label: string, error: string) => void;
    onEdgePulse: (edgeId: string) => void;
    onFinish: (success: boolean, summary: string) => void;
}

export function runClientWorkflowSimulation(
    nodes: WorkflowNode[],
    edges: WorkflowEdge[],
    callbacks: SimulationCallbacks,
    abortSignal: AbortSignal
): () => void {
    let cancelled = false;

    // Helper to generate simulated outputs based on node tool_id
    const getMockOutput = (node: WorkflowNode): string => {
        switch (node.tool_id) {
            case 'trigger_cron':
                return `Cron fired (${node.config?.cron_expression || '0 9 * * *'})`;
            case 'trigger_event':
                return `Event triggered (${node.config?.event_type || 'manual'})`;
            case 'email_read':
                return `Fetched 3 unread messages from ${node.config?.folder || 'INBOX'}`;
            case 'email_send':
                return `Email dispatched to ${node.config?.to || 'user@example.com'}`;
            case 'task_create':
                return `Created task: "${node.config?.title || node.label}" (id: #104)`;
            case 'task_update':
                return `Updated task status to "${node.config?.status || 'completed'}"`;
            case 'calendar_event':
                return `Event "${node.config?.title || 'Meeting'}" scheduled on calendar`;
            case 'calendar_check':
                return `Checked schedule: 2 upcoming events found`;
            case 'web_search':
                return `Search returned 5 articles for "${node.config?.query || 'AI'}"`;
            case 'web_scrape':
                return `Scraped 1.4KB content from ${node.config?.url || 'target URL'}`;
            case 'file_read':
                return `Read 248 lines from ${node.config?.path || 'file'}`;
            case 'file_write':
                return `Wrote payload into ${node.config?.path || 'output.txt'}`;
            case 'notify':
                return `Desktop alert posted: "${node.config?.title || 'Alert'}"`;
            case 'condition':
                return `Evaluated "${node.config?.field || 'status'}": true (branch taken)`;
            case 'delay':
                return `Waited ${node.config?.seconds || 2}s`;
            case 'agent_general':
                return `AI Agent synthesis: Formulated key insight summary`;
            case 'agent_coder':
                return `Generated clean TypeScript utility function (42 LOC)`;
            case 'agent_trader':
                return `Analyzed ${node.config?.symbol || 'AAPL'}: Bullish trend detected (RSI 44)`;
            default:
                return `Step executed successfully`;
        }
    };

    // Compute topological traversal order (BFS starting at in-degree 0)
    const inDegree: Record<string, number> = {};
    const outgoingMap: Record<string, string[]> = {};
    const edgeMap: Record<string, string> = {}; // "from->to" -> edgeId

    nodes.forEach(n => {
        inDegree[n.id] = 0;
        outgoingMap[n.id] = [];
    });

    edges.forEach(e => {
        if (inDegree[e.to] !== undefined) inDegree[e.to] += 1;
        if (outgoingMap[e.from]) outgoingMap[e.from].push(e.to);
        edgeMap[`${e.from}->${e.to}`] = e.id;
    });

    const queue: string[] = nodes.filter(n => inDegree[n.id] === 0).map(n => n.id);
    if (queue.length === 0 && nodes.length > 0) {
        // Fallback if there's a loop
        queue.push(nodes[0].id);
    }

    const visited = new Set<string>();
    const executionOrder: string[] = [];

    while (queue.length > 0) {
        const currentId = queue.shift()!;
        if (visited.has(currentId)) continue;
        visited.add(currentId);
        executionOrder.push(currentId);

        const neighbors = outgoingMap[currentId] || [];
        for (const nextId of neighbors) {
            inDegree[nextId] -= 1;
            if (inDegree[nextId] <= 0 && !visited.has(nextId)) {
                queue.push(nextId);
            }
        }
    }

    // Include any disconnected nodes
    nodes.forEach(n => {
        if (!visited.has(n.id)) {
            executionOrder.push(n.id);
        }
    });

    // Execute step by step with async pauses
    (async () => {
        for (let i = 0; i < executionOrder.length; i++) {
            if (cancelled || abortSignal.aborted) {
                callbacks.onFinish(false, 'Execution aborted by operator');
                return;
            }

            const nodeId = executionOrder[i];
            const node = nodes.find(n => n.id === nodeId);
            if (!node) continue;

            callbacks.onNodeStart(node.id, node.label);

            // Simulate execution time (350 - 550ms)
            await new Promise(r => setTimeout(r, 450));

            if (cancelled || abortSignal.aborted) {
                callbacks.onFinish(false, 'Execution aborted by operator');
                return;
            }

            const output = getMockOutput(node);
            callbacks.onNodeComplete(node.id, node.label, output);

            // Pulse edges leading from this node
            const targets = outgoingMap[node.id] || [];
            targets.forEach(targetId => {
                const edgeId = edgeMap[`${node.id}->${targetId}`];
                if (edgeId) {
                    callbacks.onEdgePulse(edgeId);
                }
            });

            await new Promise(r => setTimeout(r, 150));
        }

        callbacks.onFinish(true, `All ${executionOrder.length} nodes completed successfully`);
    })();

    return () => {
        cancelled = true;
    };
}
