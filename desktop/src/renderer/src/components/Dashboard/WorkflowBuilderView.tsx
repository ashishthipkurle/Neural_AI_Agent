import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    WorkflowNode,
    WorkflowEdge,
    WorkflowPage,
    SavedWorkflow,
    LogEntry,
    ChatMessage,
    ToolCard,
    TOOL_CARDS
} from '../Workflow/types';
import {
    workflowApi,
    connectWorkflowWebSocket,
    requestAIGraphProposal,
    runClientWorkflowSimulation
} from '../Workflow/workflowApi';
import { NodeCanvas } from '../Workflow/NodeCanvas';
import { WorkflowTitleBar } from '../Workflow/WorkflowTitleBar';
import { WorkflowPagesTabBar } from '../Workflow/WorkflowPagesTabBar';
import { WorkflowToolbox } from '../Workflow/WorkflowToolbox';
import { WorkflowBottomSplit } from '../Workflow/WorkflowBottomSplit';
import { NodeConfigDrawer } from '../Workflow/NodeConfigDrawer';
import { SavedWorkflowsDrawer } from '../Workflow/SavedWorkflowsDrawer';
import { safeSet, safeGet } from '../../lib/safeStorage';

interface WorkflowBuilderViewProps {
    onClose: () => void;
    isSidebarCollapsed?: boolean;
    isActive?: boolean;
}

const createDefaultPage = (): WorkflowPage => ({
    id: 'page-1',
    name: 'Daily Briefing & Triage',
    nodes: [
        {
            id: 'node-init-1',
            type: 'trigger',
            label: 'Morning Schedule',
            subtitle: 'Every weekday at 09:00',
            icon: 'Clock',
            tool_id: 'trigger_cron',
            category: 'Triggers',
            x: 120,
            y: 120,
            color: 'amber',
            status: 'idle',
            config: { cron_expression: '0 9 * * 1-5' }
        },
        {
            id: 'node-init-2',
            type: 'action',
            label: 'Read Emails',
            subtitle: 'Fetch 5 latest from INBOX',
            icon: 'Mail',
            tool_id: 'email_read',
            category: 'Email',
            x: 360,
            y: 120,
            color: 'blue',
            status: 'idle',
            config: { folder: 'INBOX', max_emails: 5 }
        },
        {
            id: 'node-init-3',
            type: 'agent',
            label: 'AI Summarize',
            subtitle: 'Autonomous LLM reasoning',
            icon: 'Sparkles',
            tool_id: 'agent_general',
            category: 'Agents',
            x: 600,
            y: 120,
            color: 'emerald',
            status: 'idle',
            config: { prompt: 'Extract high-priority action items and key decisions' }
        },
        {
            id: 'node-init-4',
            type: 'action',
            label: 'Send Alert',
            subtitle: 'Desktop notification',
            icon: 'Bell',
            tool_id: 'notify',
            category: 'Notify',
            x: 840,
            y: 120,
            color: 'red',
            status: 'idle',
            config: { title: 'Daily Briefing Ready' }
        }
    ],
    edges: [
        { id: 'edge-init-1', from: 'node-init-1', to: 'node-init-2', fromPort: 'out', toPort: 'in' },
        { id: 'edge-init-2', from: 'node-init-2', to: 'node-init-3', fromPort: 'out', toPort: 'in' },
        { id: 'edge-init-3', from: 'node-init-3', to: 'node-init-4', fromPort: 'out', toPort: 'in' }
    ],
    workflowId: null,
    activeScheduleCron: '0 9 * * 1-5',
    hasUnsavedChanges: false,
    isRunning: false,
    logs: [
        {
            id: 'log-boot-1',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            level: 'info',
            message: 'Setu Workflow Agent initialized'
        },
        {
            id: 'log-boot-2',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            level: 'info',
            message: 'Ready for interactive editing and execution'
        }
    ],
    chatMessages: [
        {
            id: 'msg-welcome',
            role: 'agent',
            content: "Welcome to Setu Workflow Agent. I can turn natural language into visual automation graphs, or you can drag tools directly from the toolbox onto the canvas.\n\nTry asking: \"Every morning check emails, summarize them with an AI agent, and write to a file\""
        }
    ],
    createdAt: Date.now(),
    lastModified: Date.now()
});

function loadInitialPages(): { pages: WorkflowPage[]; activeId: string } {
    try {
        const raw = safeGet('neural_workflow_pages_session_v1');
        if (raw) {
            const data = JSON.parse(raw);
            if (Array.isArray(data.pages) && data.pages.length > 0) {
                return {
                    pages: data.pages,
                    activeId: data.activeId || data.pages[0].id
                };
            }
        }
    } catch {}
    const defaultPage = createDefaultPage();
    return { pages: [defaultPage], activeId: defaultPage.id };
}

export default function WorkflowBuilderView({ onClose, isSidebarCollapsed = false, isActive = true }: WorkflowBuilderViewProps) {
    // Multi-page state
    const [pages, setPages] = useState<WorkflowPage[]>(() => loadInitialPages().pages);
    const [activePageId, setActivePageId] = useState<string>(() => loadInitialPages().activeId);

    // Derived active page (guaranteed to always be defined)
    const activePage = pages.find(p => p.id === activePageId) || pages[0] || createDefaultPage();

    // Derived active page properties
    const workflowId = activePage.workflowId;
    const workflowName = activePage.name;
    const nodes = activePage.nodes;
    const edges = activePage.edges;
    const activeScheduleCron = activePage.activeScheduleCron;
    const hasUnsavedChanges = activePage.hasUnsavedChanges;
    const isRunning = !!activePage.isRunning;
    const logs = activePage.logs;
    const chatMessages = activePage.chatMessages;

    // Track multi-page runs + Setu chat synthesis and report background working state cleanly
    const [isChatProcessing, setIsChatProcessing] = useState<boolean>(false);
    const isAnyWorkflowBusy = pages.some((p) => Boolean(p.isRunning)) || isChatProcessing;
    useEffect(() => {
        window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'workflow', isWorking: isAnyWorkflowBusy } }));
    }, [isAnyWorkflowBusy]);

    // Granular setters updating active page
    const setNodes = useCallback((action: React.SetStateAction<WorkflowNode[]>) => {
        setPages(prev => prev.map(p => {
            if (p.id !== activePageId) return p;
            const nextNodes = typeof action === 'function' ? action(p.nodes) : action;
            return { ...p, nodes: nextNodes, lastModified: Date.now() };
        }));
    }, [activePageId]);

    const setEdges = useCallback((action: React.SetStateAction<WorkflowEdge[]>) => {
        setPages(prev => prev.map(p => {
            if (p.id !== activePageId) return p;
            const nextEdges = typeof action === 'function' ? action(p.edges) : action;
            return { ...p, edges: nextEdges, lastModified: Date.now() };
        }));
    }, [activePageId]);

    const setWorkflowName = useCallback((name: string) => {
        setPages(prev => prev.map(p => p.id === activePageId ? { ...p, name, lastModified: Date.now() } : p));
    }, [activePageId]);

    const setWorkflowId = useCallback((id: string | null) => {
        setPages(prev => prev.map(p => p.id === activePageId ? { ...p, workflowId: id, lastModified: Date.now() } : p));
    }, [activePageId]);

    const setActiveScheduleCron = useCallback((cron: string | null) => {
        setPages(prev => prev.map(p => p.id === activePageId ? { ...p, activeScheduleCron: cron, lastModified: Date.now() } : p));
    }, [activePageId]);

    const setHasUnsavedChanges = useCallback((val: boolean) => {
        setPages(prev => prev.map(p => p.id === activePageId ? { ...p, hasUnsavedChanges: val } : p));
    }, [activePageId]);

    const setIsRunning = useCallback((val: boolean) => {
        setPages(prev => prev.map(p => p.id === activePageId ? { ...p, isRunning: val } : p));
    }, [activePageId]);

    const setLogs = useCallback((action: React.SetStateAction<LogEntry[]>) => {
        setPages(prev => prev.map(p => {
            if (p.id !== activePageId) return p;
            const nextLogs = typeof action === 'function' ? action(p.logs) : action;
            return { ...p, logs: nextLogs };
        }));
    }, [activePageId]);

    const setChatMessages = useCallback((action: React.SetStateAction<ChatMessage[]>) => {
        setPages(prev => prev.map(p => {
            if (p.id !== activePageId) return p;
            const nextMsgs = typeof action === 'function' ? action(p.chatMessages) : action;
            return { ...p, chatMessages: nextMsgs };
        }));
    }, [activePageId]);

    // Selection states
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

    // Active traversing edges for pulse effect
    const [activeEdgeIds, setActiveEdgeIds] = useState<Set<string>>(new Set());

    // Execution state
    const [isSaving, setIsSaving] = useState<boolean>(false);
    const abortControllerRef = useRef<AbortController | null>(null);
    const simulationCancelRef = useRef<(() => void) | null>(null);

    // Drawers
    const [showConfigDrawer, setShowConfigDrawer] = useState<boolean>(false);
    const [showSavedDrawer, setShowSavedDrawer] = useState<boolean>(false);
    const [savedWorkflows, setSavedWorkflows] = useState<SavedWorkflow[]>([]);

    // Save pages safely to safeStorage on change
    useEffect(() => {
        try {
            const payload = {
                activeId: activePageId,
                pages: pages.map(p => ({
                    id: p.id,
                    name: p.name,
                    nodes: p.nodes,
                    edges: p.edges,
                    workflowId: p.workflowId,
                    activeScheduleCron: p.activeScheduleCron,
                    hasUnsavedChanges: p.hasUnsavedChanges,
                    createdAt: p.createdAt,
                    lastModified: p.lastModified,
                    logs: p.logs.slice(-10),
                    chatMessages: p.chatMessages.slice(-10)
                }))
            };
            safeSet('neural_workflow_pages_session_v1', JSON.stringify(payload));
        } catch (err) {
            console.warn('[workflow] Failed to persist pages session:', err);
        }
    }, [pages, activePageId]);

    const addLog = useCallback((level: LogEntry['level'], message: string, nodeId?: string) => {
        setLogs(prev => [
            ...prev.slice(-200),
            {
                id: `log-${Date.now()}-${Math.random()}`,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                level,
                message,
                nodeId
            }
        ]);
    }, [setLogs]);

    // ── PAGE MANAGEMENT ACTIONS ──
    const handleCreatePage = useCallback((presetName?: string) => {
        const newPageId = `page-${Date.now()}`;
        const pageNum = pages.length + 1;
        const name = presetName || `Automation Page ${pageNum}`;
        const newPage: WorkflowPage = {
            id: newPageId,
            name,
            nodes: [],
            edges: [],
            workflowId: null,
            activeScheduleCron: null,
            hasUnsavedChanges: false,
            isRunning: false,
            logs: [
                {
                    id: `log-${Date.now()}-1`,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                    level: 'info',
                    message: `Page "${name}" created. Ready for new automation.`
                }
            ],
            chatMessages: [
                {
                    id: `msg-${Date.now()}-welcome`,
                    role: 'agent',
                    content: `This is a new automation page. Describe your workflow in plain English or drag tools from the toolbox.\n\nYour other pages remain active and safe!`
                }
            ],
            createdAt: Date.now(),
            lastModified: Date.now()
        };

        setPages(prev => [...prev, newPage]);
        setActivePageId(newPageId);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setShowConfigDrawer(false);
    }, [pages.length]);

    const handleClosePage = useCallback((pageId: string) => {
        if (pages.length <= 1) {
            handleClearCanvas();
            return;
        }

        const idx = pages.findIndex(p => p.id === pageId);
        const newPages = pages.filter(p => p.id !== pageId);
        setPages(newPages);

        if (activePageId === pageId) {
            const nextIdx = Math.max(0, idx - 1);
            setActivePageId(newPages[nextIdx].id);
            setSelectedNodeId(null);
            setSelectedEdgeId(null);
            setShowConfigDrawer(false);
        }
    }, [pages, activePageId]);

    const handleDuplicatePage = useCallback((pageId: string) => {
        const source = pages.find(p => p.id === pageId);
        if (!source) return;

        const newPageId = `page-${Date.now()}`;
        const duplicated: WorkflowPage = {
            ...source,
            id: newPageId,
            name: `${source.name} (Copy)`,
            workflowId: null,
            hasUnsavedChanges: true,
            isRunning: false,
            nodes: source.nodes.map(n => ({ ...n, status: 'idle' })),
            edges: [...source.edges],
            logs: [
                {
                    id: `log-${Date.now()}-dup`,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                    level: 'info',
                    message: `Duplicated from "${source.name}". Ready to customize.`
                }
            ],
            chatMessages: [...source.chatMessages],
            createdAt: Date.now(),
            lastModified: Date.now()
        };

        setPages(prev => [...prev, duplicated]);
        setActivePageId(newPageId);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setShowConfigDrawer(false);
    }, [pages]);

    const handleRenamePage = useCallback((pageId: string, newName: string) => {
        setPages(prev => prev.map(p => p.id === pageId ? { ...p, name: newName, hasUnsavedChanges: true } : p));
    }, []);

    useEffect(() => {
        if (!isActive) return;
        const raf = window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        return () => window.cancelAnimationFrame(raf);
    }, [isActive]);

    // Keyboard Shortcuts: Ctrl+T (New Page), Ctrl+W (Close Page) — active view only
    useEffect(() => {
        if (!isActive) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
                e.preventDefault();
                handleCreatePage();
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
                const activeTag = document.activeElement?.tagName?.toLowerCase();
                if (activeTag !== 'input' && activeTag !== 'textarea') {
                    e.preventDefault();
                    handleClosePage(activePageId);
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isActive, handleCreatePage, handleClosePage, activePageId]);

    // ── WebSocket subscription for live execution status ──
    useEffect(() => {
        const disconnect = connectWorkflowWebSocket((event) => {
            if (event.type === 'workflow_node_status' && event.node_id) {
                setNodes(prev => prev.map(n =>
                    n.id === event.node_id ? { ...n, status: event.status as any } : n
                ));

                if (event.status === 'running') {
                    addLog('run', `Executing ${event.label || event.node_id}`, event.node_id);
                } else if (event.status === 'done') {
                    addLog('ok', `${event.label || event.node_id} completed: ${event.output || 'OK'}`, event.node_id);
                } else if (event.status === 'error') {
                    addLog('err', `${event.label || event.node_id} failed: ${event.output || 'Error'}`, event.node_id);
                }
            } else if (event.type === 'workflow_run_start') {
                setIsRunning(true);
                addLog('info', `Workflow execution started (${event.node_count ?? 0} nodes)`);
            } else if (event.type === 'workflow_run_complete') {
                setIsRunning(false);
                addLog('ok', `Workflow execution ${event.status || 'finished'}`);
            }
        });

        return () => disconnect();
    }, [addLog]);

    // ── Load saved workflows from backend store on mount ──
    const loadSavedList = useCallback(async () => {
        try {
            const data = await workflowApi.list();
            if (Array.isArray(data.workflows)) {
                setSavedWorkflows(data.workflows);
            }
        } catch {
            // Backend offline - use local state
        }
    }, []);

    useEffect(() => {
        loadSavedList();
    }, [loadSavedList]);

    // ── Select node handling ──
    const handleSelectNode = useCallback((nodeId: string | null) => {
        setSelectedNodeId(nodeId);
        if (nodeId) {
            setShowConfigDrawer(true);
        } else {
            setShowConfigDrawer(false);
        }
    }, []);

    // ── Node Position Update ──
    const handleUpdateNodePosition = useCallback((nodeId: string, x: number, y: number) => {
        setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, x, y } : n));
        setHasUnsavedChanges(true);
    }, []);

    // ── Node Property Update ──
    const handleUpdateNode = useCallback((nodeId: string, updates: Partial<WorkflowNode>) => {
        setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, ...updates } : n));
        setHasUnsavedChanges(true);
    }, []);

    // ── Add Edge ──
    const handleAddEdge = useCallback((from: string, to: string) => {
        if (from === to) return; // Prevent self-loop
        const exists = edges.some(e => e.from === from && e.to === to);
        if (exists) return; // Prevent duplicate edge

        const newEdge: WorkflowEdge = {
            id: `edge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            from,
            to,
            fromPort: 'out',
            toPort: 'in'
        };

        setEdges(prev => [...prev, newEdge]);
        setHasUnsavedChanges(true);
        addLog('info', `Connected node to step`);
    }, [edges, addLog]);

    // ── Delete Node ──
    const handleDeleteNode = useCallback((nodeId: string) => {
        setNodes(prev => prev.filter(n => n.id !== nodeId));
        setEdges(prev => prev.filter(e => e.from !== nodeId && e.to !== nodeId));
        if (selectedNodeId === nodeId) {
            setSelectedNodeId(null);
            setShowConfigDrawer(false);
        }
        setHasUnsavedChanges(true);
        addLog('warn', `Removed node`);
    }, [selectedNodeId, addLog]);

    // ── Duplicate Node ──
    const handleDuplicateNode = useCallback((nodeId: string) => {
        const sourceNode = nodes.find(n => n.id === nodeId);
        if (!sourceNode) return;

        const newNode: WorkflowNode = {
            ...sourceNode,
            id: `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            label: `${sourceNode.label} (Copy)`,
            x: sourceNode.x + 40,
            y: sourceNode.y + 40,
            status: 'idle'
        };

        setNodes(prev => [...prev, newNode]);
        setSelectedNodeId(newNode.id);
        setHasUnsavedChanges(true);
        addLog('info', `Duplicated "${sourceNode.label}"`);
    }, [nodes, addLog]);

    // ── Delete Edge ──
    const handleDeleteEdge = useCallback((edgeId: string) => {
        setEdges(prev => prev.filter(e => e.id !== edgeId));
        if (selectedEdgeId === edgeId) {
            setSelectedEdgeId(null);
        }
        setHasUnsavedChanges(true);
        addLog('warn', `Removed edge connection`);
    }, [selectedEdgeId, addLog]);

    // ── Drop tool chip from toolbox onto canvas ──
    const handleDropToolChip = useCallback((tool: ToolCard, worldX: number, worldY: number) => {
        const newNode: WorkflowNode = {
            id: `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            type: tool.type,
            label: tool.label,
            subtitle: tool.subtitle,
            icon: tool.icon,
            tool_id: tool.id,
            category: tool.category,
            x: Math.max(20, worldX),
            y: Math.max(20, worldY),
            color: tool.color,
            status: 'idle',
            config: { ...(tool.defaultConfig || {}) }
        };

        setNodes(prev => [...prev, newNode]);
        setSelectedNodeId(newNode.id);
        setShowConfigDrawer(true);
        setHasUnsavedChanges(true);
        addLog('info', `Added "${tool.label}" node to canvas`);
    }, [addLog]);

    // ── RUN WORKFLOW (Real Backend Execution + Client Simulator Fallback) ──
    const handleRunWorkflow = async () => {
        if (nodes.length === 0 || isRunning) return;

        // Reset all node statuses
        setNodes(prev => prev.map(n => ({ ...n, status: 'idle' })));
        setActiveEdgeIds(new Set());
        setIsRunning(true);
        addLog('info', `▶ Initiating workflow run (${nodes.length} nodes)`);

        abortControllerRef.current = new AbortController();

        // Check if real backend is available
        const backendOnline = await workflowApi.isBackendHealthy();

        if (backendOnline) {
            try {
                if (workflowId) {
                    await workflowApi.update(workflowId, workflowName, nodes, edges);
                    await workflowApi.run(workflowId);
                } else {
                    await workflowApi.runInline(nodes, edges);
                }
                // WebSocket will stream node updates
            } catch (err: any) {
                addLog('err', `Backend run failed: ${err.message}. Switching to local dry-run simulation.`);
                startSimulation();
            }
        } else {
            // Local documented dry-run simulator
            addLog('info', `Executing local dry-run simulation with topological traversal`);
            startSimulation();
        }
    };

    const startSimulation = () => {
        simulationCancelRef.current = runClientWorkflowSimulation(
            nodes,
            edges,
            {
                onNodeStart: (nodeId, label) => {
                    setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, status: 'running' } : n));
                    addLog('run', `Executing ${label}`, nodeId);
                },
                onNodeComplete: (nodeId, label, output) => {
                    setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, status: 'done' } : n));
                    addLog('ok', `${label} completed: ${output}`, nodeId);
                },
                onNodeError: (nodeId, label, error) => {
                    setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, status: 'error' } : n));
                    addLog('err', `${label} failed: ${error}`, nodeId);
                },
                onEdgePulse: (edgeId) => {
                    setActiveEdgeIds(prev => new Set([...prev, edgeId]));
                    setTimeout(() => {
                        setActiveEdgeIds(prev => {
                            const next = new Set(prev);
                            next.delete(edgeId);
                            return next;
                        });
                    }, 800);
                },
                onFinish: (success, summary) => {
                    setIsRunning(false);
                    setActiveEdgeIds(new Set());
                    addLog(success ? 'ok' : 'warn', `■ ${summary}`);
                }
            },
            abortControllerRef.current!.signal
        );
    };

    // ── STOP / ABORT WORKFLOW ──
    const handleStopWorkflow = () => {
        if (!isRunning) return;

        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }
        if (simulationCancelRef.current) {
            simulationCancelRef.current();
            simulationCancelRef.current = null;
        }

        setIsRunning(false);
        setActiveEdgeIds(new Set());
        setNodes(prev => prev.map(n => n.status === 'running' ? { ...n, status: 'idle' } : n));
        addLog('warn', `Execution aborted by operator`);
    };

    // ── SAVE WORKFLOW ──
    const handleSaveWorkflow = async () => {
        if (nodes.length === 0) return;
        setIsSaving(true);
        addLog('info', `Saving workflow "${workflowName}"…`);

        try {
            if (workflowId) {
                await workflowApi.update(workflowId, workflowName, nodes, edges);
                addLog('ok', `Workflow updated: ${workflowName}`);
            } else {
                const res = await workflowApi.create(workflowName, nodes, edges);
                if (res?.workflow?.id) {
                    setWorkflowId(res.workflow.id);
                }
                addLog('ok', `Workflow saved: ${workflowName}`);
            }
            setHasUnsavedChanges(false);
            loadSavedList();
        } catch (err: any) {
            addLog('err', `Save failed: ${err.message || err}`);
        } finally {
            setIsSaving(false);
        }
    };

    // ── SCHEDULE WORKFLOW ──
    const handleSetSchedule = async (cron: string) => {
        setActiveScheduleCron(cron);
        addLog('ok', `Cron schedule active: ${cron}. This task is now automated! You can create another automation in a new page.`);
        if (!workflowId) {
            addLog('info', `Schedule set locally (${cron}). Save workflow to activate backend scheduler.`);
            return;
        }

        try {
            await workflowApi.setSchedule(workflowId, cron);
            addLog('ok', `Backend cron scheduler active: ${cron}`);
            loadSavedList();
        } catch (err: any) {
            addLog('err', `Scheduling failed: ${err.message}`);
        }
    };

    const handleRemoveSchedule = async () => {
        setActiveScheduleCron(null);
        if (workflowId) {
            try {
                await workflowApi.removeSchedule(workflowId);
                addLog('info', `Schedule disabled for this workflow`);
                loadSavedList();
            } catch (err: any) {
                addLog('err', `Failed to remove schedule: ${err.message}`);
            }
        }
    };

    // ── CLEAR WORKFLOW CANVAS ──
    const handleClearCanvas = () => {
        handleStopWorkflow();
        setNodes([]);
        setEdges([]);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setShowConfigDrawer(false);
        setWorkflowId(null);
        setWorkflowName('Untitled Workflow');
        setActiveScheduleCron(null);
        setHasUnsavedChanges(false);
        addLog('warn', `Canvas cleared for current page`);
    };

    // ── LOAD SAVED WORKFLOW ──
    const handleLoadSaved = (wf: SavedWorkflow, inNewPage: boolean = false) => {
        handleStopWorkflow();
        if (inNewPage) {
            const newPageId = `page-${Date.now()}`;
            const newPage: WorkflowPage = {
                id: newPageId,
                name: wf.name,
                nodes: wf.nodes || [],
                edges: wf.edges || [],
                workflowId: wf.id,
                activeScheduleCron: wf.schedule?.cron_expression || null,
                hasUnsavedChanges: false,
                isRunning: false,
                logs: [
                    {
                        id: `log-${Date.now()}-open`,
                        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                        level: 'ok',
                        message: `Opened saved workflow "${wf.name}" in new page (${wf.nodes?.length || 0} nodes)`
                    }
                ],
                chatMessages: [
                    {
                        id: `msg-${Date.now()}-welcome`,
                        role: 'agent',
                        content: `Loaded "${wf.name}". You can inspect, test, or expand this automation.`
                    }
                ],
                createdAt: Date.now(),
                lastModified: Date.now()
            };
            setPages(prev => [...prev, newPage]);
            setActivePageId(newPageId);
            setSelectedNodeId(null);
            setSelectedEdgeId(null);
            setShowConfigDrawer(false);
            setShowSavedDrawer(false);
            return;
        }

        setNodes(wf.nodes || []);
        setEdges(wf.edges || []);
        setWorkflowId(wf.id);
        setWorkflowName(wf.name);
        setActiveScheduleCron(wf.schedule?.cron_expression || null);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setShowConfigDrawer(false);
        setShowSavedDrawer(false);
        setHasUnsavedChanges(false);
        addLog('ok', `Loaded saved workflow "${wf.name}" (${wf.nodes?.length || 0} nodes)`);
    };

    // ── DELETE SAVED WORKFLOW ──
    const handleDeleteSaved = async (id: string) => {
        try {
            await workflowApi.delete(id);
            if (workflowId === id) {
                setWorkflowId(null);
                setWorkflowName('Untitled Workflow');
            }
            loadSavedList();
            addLog('warn', `Workflow deleted from storage`);
        } catch (err: any) {
            addLog('err', `Delete failed: ${err.message}`);
        }
    };

    // ── CHAT PANEL PROPOSAL & STEP-BY-STEP ADDITION ──
    const handleSendChatMessage = async (userPrompt: string) => {
        const userMsg: ChatMessage = {
            id: `msg-${Date.now()}-user`,
            role: 'user',
            content: userPrompt
        };
        setChatMessages(prev => [...prev, userMsg]);
        setIsChatProcessing(true);
        addLog('info', `Agent analyzing: "${userPrompt.slice(0, 48)}"`);

        try {
            const plan = await requestAIGraphProposal(userPrompt);

            if (plan.success && plan.nodes.length > 0) {
                // Clear existing nodes and add new graph sequentially with animation
                setNodes([]);
                setEdges([]);
                setSelectedNodeId(null);

                // Add nodes one by one with a small delay
                for (let i = 0; i < plan.nodes.length; i++) {
                    const node = plan.nodes[i];
                    await new Promise(r => setTimeout(r, 180));
                    setNodes(prev => [...prev, node]);
                    addLog('info', `Added node: ${node.label}`, node.id);

                    // Add edge if applicable
                    if (i > 0 && plan.edges[i - 1]) {
                        setEdges(prev => [...prev, plan.edges[i - 1]]);
                    }
                }

                // Finish with summary message
                const assistantMsg: ChatMessage = {
                    id: `msg-${Date.now()}-agent`,
                    role: 'agent',
                    content: `I built a ${plan.nodes.length}-step workflow for you:\n${plan.summary}\n\nYou can click any node to customize its parameters, drag nodes to adjust positions, or click "Run" to test execution.`
                };
                setChatMessages(prev => [...prev, assistantMsg]);
                setHasUnsavedChanges(true);
            } else {
                const fallbackMsg: ChatMessage = {
                    id: `msg-${Date.now()}-agent`,
                    role: 'agent',
                    content: `I couldn't map that request to a workflow graph. I understand triggers (Schedule, On Event), actions (Read/Send Email, Tasks, Calendar, Web Search/Scrape, Files, Notify), logic (If/Else, Delay), and autonomous Agents (General, Coder, Trader). Try describing a trigger and action sequence!`
                };
                setChatMessages(prev => [...prev, fallbackMsg]);
            }
        } catch (err: any) {
            addLog('err', `Graph synthesis error: ${err.message}`);
        } finally {
            setIsChatProcessing(false);
        }
    };

    const selectedNode = nodes.find(n => n.id === selectedNodeId) || null;

    return (
        <main
            className={`fixed top-[64px] bottom-4 right-4 z-[30] flex flex-col overflow-hidden text-[#16151f] rounded-[22px] border border-[rgba(22,21,40,0.08)] shadow-glass transition-all duration-300 ${
                isSidebarCollapsed ? 'left-4 md:left-[84px]' : 'left-4 md:left-[296px]'
            }`}
            style={{
                backgroundColor: '#f5f6fb',
                backgroundImage: 'radial-gradient(110% 80% at 30% 0%, #ffffff 0%, #eceef6 70%)'
            }}
            role="application"
            aria-label="Setu Workflow Agent Application"
        >
            {/* 1. Title bar (56px) with frameless chrome and stacking isolation */}
            <WorkflowTitleBar
                workflowName={workflowName}
                nodeCount={nodes.length}
                edgeCount={edges.length}
                isRunning={isRunning}
                isSaving={isSaving}
                hasUnsavedChanges={hasUnsavedChanges}
                activeScheduleCron={activeScheduleCron}
                onChangeTitle={(newName) => {
                    setWorkflowName(newName);
                    setHasUnsavedChanges(true);
                }}
                onBrowseSaved={() => {
                    setShowSavedDrawer(prev => !prev);
                    loadSavedList();
                }}
                onRun={handleRunWorkflow}
                onStop={handleStopWorkflow}
                onSave={handleSaveWorkflow}
                onSetSchedule={handleSetSchedule}
                onRemoveSchedule={handleRemoveSchedule}
                onClear={handleClearCanvas}
                onClose={onClose}
            />

            {/* 1.5. Workflow Pages / Tabs Bar */}
            <WorkflowPagesTabBar
                pages={pages}
                activePageId={activePageId}
                onSelectPage={(id) => {
                    handleStopWorkflow();
                    setActivePageId(id);
                    setSelectedNodeId(null);
                    setSelectedEdgeId(null);
                    setShowConfigDrawer(false);
                }}
                onCreatePage={handleCreatePage}
                onClosePage={handleClosePage}
                onDuplicatePage={handleDuplicatePage}
                onRenamePage={handleRenamePage}
            />

            {/* 2. Canvas Engine */}
            <section
                className="flex-1 relative min-h-0 overflow-hidden"
                aria-label="Interactive Canvas View"
            >
                <NodeCanvas
                    nodes={nodes}
                    edges={edges}
                    selectedNodeId={selectedNodeId}
                    selectedEdgeId={selectedEdgeId}
                    activeEdgeIds={activeEdgeIds}
                    onSelectNode={handleSelectNode}
                    onSelectEdge={(edgeId) => {
                        setSelectedEdgeId(edgeId);
                        if (edgeId) {
                            setSelectedNodeId(null);
                            setShowConfigDrawer(false);
                        }
                    }}
                    onUpdateNodePosition={handleUpdateNodePosition}
                    onAddEdge={handleAddEdge}
                    onDeleteNode={handleDeleteNode}
                    onDuplicateNode={handleDuplicateNode}
                    onDeleteEdge={handleDeleteEdge}
                    onDropToolChip={handleDropToolChip}
                    onEmptyCanvasClick={() => {
                        setShowConfigDrawer(false);
                    }}
                />

                {/* Node Config Drawer */}
                {showConfigDrawer && selectedNode && (
                    <NodeConfigDrawer
                        node={selectedNode}
                        onUpdateNode={handleUpdateNode}
                        onClose={() => {
                            setShowConfigDrawer(false);
                            setSelectedNodeId(null);
                        }}
                    />
                )}

                {/* Saved Workflows Drawer */}
                {showSavedDrawer && (
                    <SavedWorkflowsDrawer
                        workflows={savedWorkflows}
                        activeWorkflowId={workflowId}
                        onLoadWorkflow={handleLoadSaved}
                        onDeleteWorkflow={handleDeleteSaved}
                        onClose={() => setShowSavedDrawer(false)}
                    />
                )}
            </section>

            {/* 3. Toolbox */}
            <WorkflowToolbox
                onSelectTool={(tool) => {
                    handleDropToolChip(tool, 300, 200);
                }}
            />

            {/* 4. Bottom Split (Chat + Logs) */}
            <WorkflowBottomSplit
                chatMessages={chatMessages}
                isChatProcessing={isChatProcessing}
                logs={logs}
                onSendChatMessage={handleSendChatMessage}
                onClearLogs={() => setLogs([])}
            />
        </main>
    );
}
