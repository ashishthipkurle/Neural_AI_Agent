import React from 'react';

/* =========================================================================
   WORKFLOW AGENT TYPES & SCHEMAS
   ========================================================================= */

export type NodeKind = 'trigger' | 'action' | 'logic' | 'agent' | 'condition';

export type NodeStatus = 'idle' | 'running' | 'done' | 'error';

export interface NodeConfig {
    [key: string]: any;
}

export interface WorkflowNode {
    id: string;
    type: NodeKind;
    label: string;
    subtitle?: string;
    icon: string;
    tool_id: string;
    category: string;
    x: number;
    y: number;
    color: string;
    status?: NodeStatus;
    statusMessage?: string;
    config?: NodeConfig;
}

export interface WorkflowEdge {
    id: string;
    from: string;
    to: string;
    fromPort?: 'out';
    toPort?: 'in';
    active?: boolean;
}

export interface LogEntry {
    id: string;
    timestamp: string;
    level: 'run' | 'ok' | 'err' | 'warn' | 'info';
    message: string;
    nodeId?: string;
}

export interface ChatMessage {
    id: string;
    role: 'user' | 'agent';
    content: string;
    timestamp?: string;
    isStreaming?: boolean;
}

export interface WorkflowPage {
    id: string;
    name: string;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    workflowId: string | null;
    activeScheduleCron: string | null;
    hasUnsavedChanges: boolean;
    isRunning?: boolean;
    logs: LogEntry[];
    chatMessages: ChatMessage[];
    createdAt: number;
    lastModified: number;
}

export interface SavedWorkflow {
    id: string;
    name: string;
    description: string;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    config?: any;
    created_at: string;
    updated_at: string;
    schedule?: {
        cron_expression: string;
        is_active: boolean;
        last_run?: string;
        next_run?: string;
    } | null;
}

export interface WorkflowRun {
    id: string;
    workflow_id: string;
    status: string;
    trigger_type: string;
    started_at: string;
    finished_at: string | null;
    node_results: Record<string, any>;
    logs: Array<{ node_id: string; label: string; status: string; output: string; elapsed_seconds?: number }>;
    error_message: string | null;
}

/* =========================================================================
   TOOL CATEGORIES & DEFINITIONS
   ========================================================================= */

export type ToolCategory =
    | 'All'
    | 'Triggers'
    | 'Email'
    | 'Tasks'
    | 'Calendar'
    | 'Web'
    | 'Files'
    | 'Notify'
    | 'Logic'
    | 'Agents';

export interface ToolCard {
    id: string;
    label: string;
    subtitle: string;
    icon: string;
    category: ToolCategory;
    type: NodeKind;
    color: string;
    defaultConfig?: NodeConfig;
}

export const CATEGORIES: ToolCategory[] = [
    'All',
    'Triggers',
    'Email',
    'Tasks',
    'Calendar',
    'Web',
    'Files',
    'Notify',
    'Logic',
    'Agents',
];

export const TOOL_CARDS: ToolCard[] = [
    // Triggers
    {
        id: 'trigger_cron',
        label: 'Schedule',
        subtitle: 'Recurring interval or cron timer',
        icon: 'Clock',
        category: 'Triggers',
        type: 'trigger',
        color: 'amber',
        defaultConfig: { cron_expression: '0 9 * * *' }
    },
    {
        id: 'trigger_event',
        label: 'On Event',
        subtitle: 'Manual trigger or webhook event',
        icon: 'Zap',
        category: 'Triggers',
        type: 'trigger',
        color: 'amber',
        defaultConfig: { event_type: 'manual' }
    },

    // Email
    {
        id: 'email_read',
        label: 'Read Emails',
        subtitle: 'Fetch unread messages via IMAP',
        icon: 'Mail',
        category: 'Email',
        type: 'action',
        color: 'blue',
        defaultConfig: { folder: 'INBOX', max_emails: 5 }
    },
    {
        id: 'email_send',
        label: 'Send Email',
        subtitle: 'Dispatch email message via SMTP',
        icon: 'Send',
        category: 'Email',
        type: 'action',
        color: 'blue',
        defaultConfig: { to: 'team@example.com', subject: 'Workflow Notification', body: 'Workflow completed successfully.' }
    },

    // Tasks
    {
        id: 'task_create',
        label: 'Create Task',
        subtitle: 'Add new item to project board',
        icon: 'CheckSquare',
        category: 'Tasks',
        type: 'action',
        color: 'green',
        defaultConfig: { title: 'New Task', priority: 'medium' }
    },
    {
        id: 'task_update',
        label: 'Update Task',
        subtitle: 'Change status or priority',
        icon: 'CheckCircle',
        category: 'Tasks',
        type: 'action',
        color: 'green',
        defaultConfig: { status: 'completed' }
    },

    // Calendar
    {
        id: 'calendar_event',
        label: 'Create Event',
        subtitle: 'Schedule meeting or calendar reminder',
        icon: 'Calendar',
        category: 'Calendar',
        type: 'action',
        color: 'purple',
        defaultConfig: { title: 'Sync Session', duration_minutes: 30 }
    },
    {
        id: 'calendar_check',
        label: 'Check Schedule',
        subtitle: 'Inspect calendar for free slots',
        icon: 'CalendarCheck',
        category: 'Calendar',
        type: 'action',
        color: 'purple',
        defaultConfig: { days_ahead: 1 }
    },

    // Web
    {
        id: 'web_search',
        label: 'Web Search',
        subtitle: 'Query search engine for fresh results',
        icon: 'Globe',
        category: 'Web',
        type: 'action',
        color: 'cyan',
        defaultConfig: { query: 'AI latest developments' }
    },
    {
        id: 'web_scrape',
        label: 'Scrape Page',
        subtitle: 'Extract text and data from URL',
        icon: 'Compass',
        category: 'Web',
        type: 'action',
        color: 'cyan',
        defaultConfig: { url: 'https://news.ycombinator.com' }
    },

    // Files
    {
        id: 'file_read',
        label: 'Read File',
        subtitle: 'Load text or json from workspace',
        icon: 'FileText',
        category: 'Files',
        type: 'action',
        color: 'orange',
        defaultConfig: { path: 'notes.md' }
    },
    {
        id: 'file_write',
        label: 'Write File',
        subtitle: 'Save or append content to file',
        icon: 'Save',
        category: 'Files',
        type: 'action',
        color: 'orange',
        defaultConfig: { path: 'summary.txt', content: 'Generated workflow summary' }
    },

    // Notify
    {
        id: 'notify',
        label: 'Send Alert',
        subtitle: 'Trigger desktop toast notification',
        icon: 'Bell',
        category: 'Notify',
        type: 'action',
        color: 'red',
        defaultConfig: { title: 'Workflow Alert', message: 'Step completed.' }
    },

    // Logic
    {
        id: 'condition',
        label: 'If / Else',
        subtitle: 'Branch path based on condition',
        icon: 'GitBranch',
        category: 'Logic',
        type: 'condition',
        color: 'violet',
        defaultConfig: { field: 'success', operator: 'equals', value: 'true' }
    },
    {
        id: 'delay',
        label: 'Wait / Delay',
        subtitle: 'Pause flow for specified seconds',
        icon: 'Timer',
        category: 'Logic',
        type: 'action',
        color: 'slate',
        defaultConfig: { seconds: 3 }
    },

    // Agents
    {
        id: 'agent_general',
        label: 'General Agent',
        subtitle: 'Autonomous LLM reasoning step',
        icon: 'Sparkles',
        category: 'Agents',
        type: 'agent',
        color: 'emerald',
        defaultConfig: { prompt: 'Analyze previous step input and formulate actionable response' }
    },
    {
        id: 'agent_coder',
        label: 'Coding Agent',
        subtitle: 'Synthesize or inspect code snippets',
        icon: 'Terminal',
        category: 'Agents',
        type: 'agent',
        color: 'purple',
        defaultConfig: { prompt: 'Generate TypeScript utility function' }
    },
    {
        id: 'agent_trader',
        label: 'Trading Agent',
        subtitle: 'Analyze market symbol & generate signal',
        icon: 'TrendingUp',
        category: 'Agents',
        type: 'agent',
        color: 'cyan',
        defaultConfig: { symbol: 'AAPL', action: 'analyze' }
    },
    {
        id: 'computer_use_step',
        label: 'Vayu Desktop Step',
        subtitle: 'Click, type, hotkey or scroll on desktop',
        icon: 'Compass',
        category: 'Agents',
        type: 'action',
        color: 'violet',
        defaultConfig: { action_type: 'click', target_label: '', params: { x: 0, y: 0 }, settle_ms: 350 }
    },
];

/* =========================================================================
   CATEGORY COLOR TOKENS
   ========================================================================= */

export interface ColorToken {
    accent: string;
    border: string;
    bg: string;
    text: string;
    glow: string;
    solid: string;
}

export const COLOR_TOKENS: Record<string, ColorToken> = {
    amber: {
        accent: '#f59e0b',
        border: 'rgba(245, 158, 11, 0.35)',
        bg: 'rgba(245, 158, 11, 0.08)',
        text: '#a16207',
        glow: 'rgba(245, 158, 11, 0.25)',
        solid: '#d97706'
    },
    blue: {
        accent: '#3b82f6',
        border: 'rgba(59, 130, 246, 0.35)',
        bg: 'rgba(59, 130, 246, 0.08)',
        text: '#1d4ed8',
        glow: 'rgba(59, 130, 246, 0.25)',
        solid: '#2563eb'
    },
    green: {
        accent: '#10b981',
        border: 'rgba(16, 185, 129, 0.35)',
        bg: 'rgba(16, 185, 129, 0.08)',
        text: '#047857',
        glow: 'rgba(16, 185, 129, 0.25)',
        solid: '#059669'
    },
    emerald: {
        accent: '#0f9d74',
        border: 'rgba(15, 157, 116, 0.35)',
        bg: 'rgba(15, 157, 116, 0.08)',
        text: '#0f9d74',
        glow: 'rgba(15, 157, 116, 0.25)',
        solid: '#0f9d74'
    },
    purple: {
        accent: '#8b5cf6',
        border: 'rgba(139, 92, 246, 0.35)',
        bg: 'rgba(139, 92, 246, 0.08)',
        text: '#6d28d9',
        glow: 'rgba(139, 92, 246, 0.25)',
        solid: '#7c3aed'
    },
    cyan: {
        accent: '#06b6d4',
        border: 'rgba(6, 182, 212, 0.35)',
        bg: 'rgba(6, 182, 212, 0.08)',
        text: '#0e7490',
        glow: 'rgba(6, 182, 212, 0.25)',
        solid: '#0891b2'
    },
    orange: {
        accent: '#f97316',
        border: 'rgba(249, 115, 22, 0.35)',
        bg: 'rgba(249, 115, 22, 0.08)',
        text: '#c2410c',
        glow: 'rgba(249, 115, 22, 0.25)',
        solid: '#ea580c'
    },
    red: {
        accent: '#e5484d',
        border: 'rgba(229, 72, 77, 0.35)',
        bg: 'rgba(229, 72, 77, 0.08)',
        text: '#b91c1c',
        glow: 'rgba(229, 72, 77, 0.25)',
        solid: '#dc2626'
    },
    violet: {
        accent: '#7c4dff',
        border: 'rgba(124, 77, 255, 0.35)',
        bg: 'rgba(124, 77, 255, 0.08)',
        text: '#5838d6',
        glow: 'rgba(124, 77, 255, 0.25)',
        solid: '#6844e3'
    },
    slate: {
        accent: '#64748b',
        border: 'rgba(100, 116, 139, 0.35)',
        bg: 'rgba(100, 116, 139, 0.08)',
        text: '#475569',
        glow: 'rgba(100, 116, 139, 0.25)',
        solid: '#64748b'
    }
};

/* =========================================================================
   CONFIG FIELD DEFINITIONS
   ========================================================================= */

export interface ConfigField {
    key: string;
    label: string;
    type: 'text' | 'number' | 'select' | 'textarea';
    placeholder?: string;
    options?: string[];
}

export const NODE_CONFIG_SCHEMAS: Record<string, ConfigField[]> = {
    trigger_cron: [
        { key: 'cron_expression', label: 'Cron Expression', type: 'text', placeholder: '0 9 * * *  (Daily 9:00 AM)' },
    ],
    trigger_event: [
        { key: 'event_type', label: 'Event Trigger Type', type: 'select', options: ['manual', 'webhook', 'file_change'] },
    ],
    email_read: [
        { key: 'folder', label: 'Mailbox Folder', type: 'text', placeholder: 'INBOX' },
        { key: 'max_emails', label: 'Max Messages', type: 'number', placeholder: '5' },
    ],
    email_send: [
        { key: 'to', label: 'Recipient Email', type: 'text', placeholder: 'recipient@domain.com' },
        { key: 'subject', label: 'Subject Line', type: 'text', placeholder: 'Workflow Update' },
        { key: 'body', label: 'Message Body', type: 'textarea', placeholder: 'Summary content or dynamic data' },
    ],
    task_create: [
        { key: 'title', label: 'Task Title', type: 'text', placeholder: 'Workflow Action Item' },
        { key: 'priority', label: 'Priority', type: 'select', options: ['low', 'medium', 'high', 'critical'] },
        { key: 'description', label: 'Description', type: 'textarea', placeholder: 'Details of the generated task' },
    ],
    task_update: [
        { key: 'status', label: 'New Status', type: 'select', options: ['pending', 'in_progress', 'completed', 'cancelled'] },
    ],
    calendar_event: [
        { key: 'title', label: 'Event Title', type: 'text', placeholder: 'Sync Meeting' },
        { key: 'duration_minutes', label: 'Duration (Minutes)', type: 'number', placeholder: '30' },
    ],
    calendar_check: [
        { key: 'days_ahead', label: 'Window (Days)', type: 'number', placeholder: '1' },
    ],
    web_search: [
        { key: 'query', label: 'Search Query', type: 'text', placeholder: 'e.g. Latest multi-agent patterns' },
    ],
    web_scrape: [
        { key: 'url', label: 'Target URL', type: 'text', placeholder: 'https://news.ycombinator.com' },
    ],
    file_read: [
        { key: 'path', label: 'Workspace File Path', type: 'text', placeholder: 'src/config.json' },
    ],
    file_write: [
        { key: 'path', label: 'Destination File Path', type: 'text', placeholder: 'reports/summary.txt' },
        { key: 'content', label: 'File Content', type: 'textarea', placeholder: 'Content to write...' },
    ],
    notify: [
        { key: 'title', label: 'Alert Title', type: 'text', placeholder: 'Workflow Alert' },
        { key: 'message', label: 'Alert Message', type: 'textarea', placeholder: 'Process completed successfully.' },
    ],
    condition: [
        { key: 'field', label: 'Evaluation Field', type: 'text', placeholder: 'success' },
        { key: 'operator', label: 'Comparison Operator', type: 'select', options: ['equals', 'not_equals', 'contains', 'greater_than'] },
        { key: 'value', label: 'Target Value', type: 'text', placeholder: 'true' },
    ],
    delay: [
        { key: 'seconds', label: 'Delay Duration (Seconds)', type: 'number', placeholder: '3' },
    ],
    agent_general: [
        { key: 'prompt', label: 'Agent Instruction Prompt', type: 'textarea', placeholder: 'What should the AI agent analyze or synthesize?' },
        { key: 'system_instruction', label: 'System Persona (Optional)', type: 'textarea', placeholder: 'You are an executive assistant...' },
    ],
    agent_coder: [
        { key: 'prompt', label: 'Code Task Prompt', type: 'textarea', placeholder: 'Describe the TypeScript or Python snippet to build' },
    ],
    agent_trader: [
        { key: 'symbol', label: 'Ticker Symbol', type: 'text', placeholder: 'AAPL' },
        { key: 'action', label: 'Trading Action', type: 'select', options: ['analyze', 'buy_signal', 'sell_signal', 'portfolio_review'] },
    ],
    computer_use_step: [
        { key: 'action_type', label: 'Action Type', type: 'select', options: ['click', 'double_click', 'right_click', 'type_text', 'press_key', 'hotkey', 'scroll'] },
        { key: 'target_label', label: 'UI Target Label', type: 'text', placeholder: 'Save button / Search bar' },
        { key: 'window_title', label: 'Target Window Title', type: 'text', placeholder: 'Optional window title' },
        { key: 'text', label: 'Text to Type', type: 'textarea', placeholder: 'Used when action_type is type_text' },
    ],
};
