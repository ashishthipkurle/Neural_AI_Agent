import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import {
    Sparkles,
    Trash2,
    Copy,
    CheckCircle2,
    AlertCircle,
    Loader2,
    GripVertical,
    Clock,
    Zap,
    Mail,
    Send,
    FileText,
    CheckSquare,
    CheckCircle,
    Calendar,
    CalendarCheck,
    Globe,
    Compass,
    Database,
    Save,
    Bell,
    GitBranch,
    Timer,
    Terminal,
    TrendingUp,
    LucideIcon
} from 'lucide-react';
import {
    WorkflowNode,
    WorkflowEdge,
    COLOR_TOKENS,
    ColorToken,
    TOOL_CARDS,
    ToolCard
} from './types';

// Map icon string to Lucide component
const ICON_COMPONENT_MAP: Record<string, LucideIcon> = {
    Clock,
    Zap,
    Mail,
    Send,
    FileText,
    CheckSquare,
    CheckCircle,
    Calendar,
    CalendarCheck,
    Globe,
    Compass,
    Database,
    Save,
    Bell,
    GitBranch,
    Timer,
    Sparkles,
    Terminal,
    TrendingUp
};

const NODE_WIDTH = 194;
const NODE_HEIGHT = 74;

interface NodeCanvasProps {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    selectedNodeId: string | null;
    selectedEdgeId: string | null;
    activeEdgeIds: Set<string>;
    onSelectNode: (nodeId: string | null) => void;
    onSelectEdge: (edgeId: string | null) => void;
    onUpdateNodePosition: (nodeId: string, x: number, y: number) => void;
    onAddEdge: (from: string, to: string) => void;
    onDeleteNode: (nodeId: string) => void;
    onDuplicateNode: (nodeId: string) => void;
    onDeleteEdge: (edgeId: string) => void;
    onDropToolChip: (tool: ToolCard, worldX: number, worldY: number) => void;
    onEmptyCanvasClick?: () => void;
}

export const NodeCanvas: React.FC<NodeCanvasProps> = ({
    nodes,
    edges,
    selectedNodeId,
    selectedEdgeId,
    activeEdgeIds,
    onSelectNode,
    onSelectEdge,
    onUpdateNodePosition,
    onAddEdge,
    onDeleteNode,
    onDuplicateNode,
    onDeleteEdge,
    onDropToolChip,
    onEmptyCanvasClick
}) => {
    const containerRef = useRef<HTMLDivElement>(null);

    // Pan and Zoom transform state
    const [pan, setPan] = useState<{ x: number; y: number }>({ x: 80, y: 80 });
    const [scale, setScale] = useState<number>(1);

    // Interaction states
    const [isPanning, setIsPanning] = useState(false);
    const panStartRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number }>({
        clientX: 0,
        clientY: 0,
        panX: 80,
        panY: 80
    });
    const hasMovedPanRef = useRef(false);

    // Node drag state
    const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
    const nodeDragStartRef = useRef<{ clientX: number; clientY: number; nodeX: number; nodeY: number }>({
        clientX: 0,
        clientY: 0,
        nodeX: 0,
        nodeY: 0
    });

    // Edge connection state
    const [connectingSource, setConnectingSource] = useState<{ nodeId: string; port: 'out' } | null>(null);
    const [connectionPointerWorld, setConnectionPointerWorld] = useState<{ x: number; y: number } | null>(null);
    const [hoveredTargetNodeId, setHoveredTargetNodeId] = useState<string | null>(null);

    // Fast lookup node map
    const nodeMap = useMemo(() => {
        const map = new Map<string, WorkflowNode>();
        nodes.forEach(n => map.set(n.id, n));
        return map;
    }, [nodes]);

    // Screen to local world coordinate conversion
    const screenToWorld = useCallback((screenX: number, screenY: number) => {
        if (!containerRef.current) return { x: 0, y: 0 };
        const rect = containerRef.current.getBoundingClientRect();
        const localX = screenX - rect.left;
        const localY = screenY - rect.top;
        return {
            x: (localX - pan.x) / scale,
            y: (localY - pan.y) / scale
        };
    }, [pan, scale]);

    // Zoom on Wheel centered around cursor
    const handleWheel = useCallback((e: React.WheelEvent) => {
        e.preventDefault();
        if (!containerRef.current) return;

        const rect = containerRef.current.getBoundingClientRect();
        const screenX = e.clientX - rect.left;
        const screenY = e.clientY - rect.top;

        const worldX = (screenX - pan.x) / scale;
        const worldY = (screenY - pan.y) / scale;

        // Smooth zoom factor
        const zoomDelta = -e.deltaY * 0.0012;
        const newScale = Math.min(1.7, Math.max(0.45, scale * (1 + zoomDelta)));

        const newPanX = screenX - worldX * newScale;
        const newPanY = screenY - worldY * newScale;

        setScale(newScale);
        setPan({ x: newPanX, y: newPanY });
    }, [pan, scale]);

    // Pointer down on canvas background -> begin pan
    const handleCanvasPointerDown = (e: React.PointerEvent) => {
        // Only trigger on primary button and if not clicked on a node/port
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest('.workflow-node') || target.closest('.node-port')) {
            return;
        }

        setIsPanning(true);
        hasMovedPanRef.current = false;
        panStartRef.current = {
            clientX: e.clientX,
            clientY: e.clientY,
            panX: pan.x,
            panY: pan.y
        };

        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    };

    const handleCanvasPointerMove = (e: React.PointerEvent) => {
        // Update connection ghost line
        if (connectingSource) {
            const worldPos = screenToWorld(e.clientX, e.clientY);
            setConnectionPointerWorld(worldPos);

            // Check if hovering over any input port or node
            const elemUnder = document.elementFromPoint(e.clientX, e.clientY);
            const targetNodeElem = elemUnder?.closest('.workflow-node');
            if (targetNodeElem) {
                const targetId = targetNodeElem.getAttribute('data-node-id');
                if (targetId && targetId !== connectingSource.nodeId) {
                    setHoveredTargetNodeId(targetId);
                } else {
                    setHoveredTargetNodeId(null);
                }
            } else {
                setHoveredTargetNodeId(null);
            }
        }

        // Handle panning
        if (isPanning) {
            const dx = e.clientX - panStartRef.current.clientX;
            const dy = e.clientY - panStartRef.current.clientY;
            if (Math.hypot(dx, dy) > 3) {
                hasMovedPanRef.current = true;
            }
            setPan({
                x: panStartRef.current.panX + dx,
                y: panStartRef.current.panY + dy
            });
        }

        // Handle node dragging
        if (draggingNodeId) {
            const dx = (e.clientX - nodeDragStartRef.current.clientX) / scale;
            const dy = (e.clientY - nodeDragStartRef.current.clientY) / scale;
            const newX = Math.round(nodeDragStartRef.current.nodeX + dx);
            const newY = Math.round(nodeDragStartRef.current.nodeY + dy);
            onUpdateNodePosition(draggingNodeId, newX, newY);
        }
    };

    const handleCanvasPointerUp = (e: React.PointerEvent) => {
        if (isPanning) {
            setIsPanning(false);
            try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch {}
            // Plain click without drag clears selection
            if (!hasMovedPanRef.current) {
                onSelectNode(null);
                onSelectEdge(null);
                onEmptyCanvasClick?.();
            }
        }

        if (draggingNodeId) {
            setDraggingNodeId(null);
        }

        // Finish connection drag
        if (connectingSource) {
            if (hoveredTargetNodeId && hoveredTargetNodeId !== connectingSource.nodeId) {
                onAddEdge(connectingSource.nodeId, hoveredTargetNodeId);
            }
            setConnectingSource(null);
            setConnectionPointerWorld(null);
            setHoveredTargetNodeId(null);
        }
    };

    // Node Drag Start
    const handleNodePointerDown = (nodeId: string, e: React.PointerEvent) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest('.node-port') || target.closest('.floating-node-toolbar')) {
            return;
        }

        e.stopPropagation();
        onSelectNode(nodeId);
        onSelectEdge(null);

        const node = nodeMap.get(nodeId);
        if (!node) return;

        setDraggingNodeId(nodeId);
        nodeDragStartRef.current = {
            clientX: e.clientX,
            clientY: e.clientY,
            nodeX: node.x,
            nodeY: node.y
        };
    };

    // Start connecting from output port
    const handleStartConnecting = (nodeId: string, e: React.PointerEvent) => {
        e.stopPropagation();
        setConnectingSource({ nodeId, port: 'out' });
        const worldPos = screenToWorld(e.clientX, e.clientY);
        setConnectionPointerWorld(worldPos);
    };

    // Keyboard navigation and shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const activeTag = (document.activeElement?.tagName || '').toLowerCase();
            if (activeTag === 'input' || activeTag === 'textarea') return;

            if (e.key === 'Delete' || e.key === 'Backspace') {
                if (selectedNodeId) {
                    e.preventDefault();
                    onDeleteNode(selectedNodeId);
                } else if (selectedEdgeId) {
                    e.preventDefault();
                    onDeleteEdge(selectedEdgeId);
                }
            } else if (e.key === 'Escape') {
                onSelectNode(null);
                onSelectEdge(null);
            } else if (selectedNodeId && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();
                const node = nodeMap.get(selectedNodeId);
                if (node) {
                    const step = e.shiftKey ? 20 : 10;
                    const deltaX = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
                    const deltaY = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
                    onUpdateNodePosition(selectedNodeId, node.x + deltaX, node.y + deltaY);
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [selectedNodeId, selectedEdgeId, nodeMap, onDeleteNode, onDeleteEdge, onSelectNode, onSelectEdge, onUpdateNodePosition]);

    // Handle dropping a tool chip directly from toolbox onto the canvas
    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const toolId = e.dataTransfer.getData('neural/tool-id');
        if (!toolId) return;

        const tool = TOOL_CARDS.find(t => t.id === toolId);
        if (!tool) return;

        const worldPos = screenToWorld(e.clientX, e.clientY);
        // Center node on mouse drop position
        const worldX = Math.round(worldPos.x - NODE_WIDTH / 2);
        const worldY = Math.round(worldPos.y - NODE_HEIGHT / 2);

        onDropToolChip(tool, worldX, worldY);
    };

    return (
        <div
            ref={containerRef}
            className="relative w-full h-full overflow-hidden select-none outline-none focus:outline-none"
            style={{
                backgroundColor: '#f5f6fb',
                backgroundImage: 'radial-gradient(circle, rgba(22, 21, 40, 0.10) 1px, transparent 1px)',
                backgroundSize: '24px 24px',
                cursor: isPanning ? 'grabbing' : connectingSource ? 'crosshair' : 'default'
            }}
            onWheel={handleWheel}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            tabIndex={0}
            role="region"
            aria-label="Workflow Canvas"
        >
            {/* Subtle drifting ambient blurred blobs (reduced motion friendly) */}
            <div
                className="absolute w-[440px] h-[440px] rounded-full pointer-events-none opacity-[0.08] blur-[95px] -top-24 -left-24 bg-gradient-to-br from-[#f59e0b] to-[#fbbf24] animate-blob-drift"
                aria-hidden="true"
            />
            <div
                className="absolute w-[460px] h-[460px] rounded-full pointer-events-none opacity-[0.07] blur-[100px] bottom-0 right-10 bg-gradient-to-tr from-[#7c4dff] to-[#a78bfa] animate-blob-drift-reverse"
                aria-hidden="true"
            />

            {/* SINGLE WORLD CONTAINER TRANSFORMED TOGETHER */}
            <div
                className="world absolute inset-0 will-change-transform"
                style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
                    transformOrigin: '0 0'
                }}
            >
                {/* SVG Edge Overlay (rendered in same world coordinate space) */}
                <svg
                    className="absolute inset-0 w-full h-full"
                    style={{ overflow: 'visible', pointerEvents: 'none' }}
                >
                    <defs>
                        {/* Standard marker arrow */}
                        <marker
                            id="wf-edge-arrow"
                            viewBox="0 0 10 10"
                            refX="7"
                            refY="5"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto-start-reverse"
                        >
                            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#8a879c" />
                        </marker>

                        {/* Active running marker arrow */}
                        <marker
                            id="wf-edge-arrow-active"
                            viewBox="0 0 10 10"
                            refX="7"
                            refY="5"
                            markerWidth="7"
                            markerHeight="7"
                            orient="auto-start-reverse"
                        >
                            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#f59e0b" />
                        </marker>

                        {/* Selected edge marker arrow */}
                        <marker
                            id="wf-edge-arrow-selected"
                            viewBox="0 0 10 10"
                            refX="7"
                            refY="5"
                            markerWidth="7"
                            markerHeight="7"
                            orient="auto-start-reverse"
                        >
                            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#a16207" />
                        </marker>
                    </defs>

                    {/* Render committed edges */}
                    {edges.map(edge => {
                        const fromNode = nodeMap.get(edge.from);
                        const toNode = nodeMap.get(edge.to);
                        if (!fromNode || !toNode) return null;

                        // Port center positions
                        const x1 = fromNode.x + NODE_WIDTH;
                        const y1 = fromNode.y + NODE_HEIGHT / 2;
                        const x2 = toNode.x;
                        const y2 = toNode.y + NODE_HEIGHT / 2;

                        const d = Math.max(40, Math.abs(x2 - x1) * 0.5);
                        const pathD = `M ${x1},${y1} C ${x1 + d},${y1} ${x2 - d},${y2} ${x2},${y2}`;

                        const isSelected = selectedEdgeId === edge.id;
                        const isActive = activeEdgeIds.has(edge.id);

                        return (
                            <g key={edge.id} className="workflow-edge-group">
                                {/* Wide invisible hit path for easy edge selection */}
                                <path
                                    d={pathD}
                                    fill="none"
                                    stroke="transparent"
                                    strokeWidth={14}
                                    style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onSelectEdge(edge.id);
                                        onSelectNode(null);
                                    }}
                                />

                                {/* Visible edge path */}
                                <path
                                    d={pathD}
                                    fill="none"
                                    stroke={
                                        isSelected
                                            ? '#a16207'
                                            : isActive
                                            ? '#f59e0b'
                                            : 'rgba(22, 21, 40, 0.22)'
                                    }
                                    strokeWidth={isSelected ? 2.5 : isActive ? 2.5 : 1.75}
                                    strokeDasharray={isSelected ? 'none' : '6 4'}
                                    className={!isSelected ? 'animate-edge-flow' : ''}
                                    markerEnd={
                                        isSelected
                                            ? 'url(#wf-edge-arrow-selected)'
                                            : isActive
                                            ? 'url(#wf-edge-arrow-active)'
                                            : 'url(#wf-edge-arrow)'
                                    }
                                />

                                {/* Traversal pulse particle during execution */}
                                {isActive && (
                                    <circle r="4" fill="#f59e0b" filter="drop-shadow(0 0 4px #f59e0b)">
                                        <animateMotion dur="0.9s" repeatCount="indefinite" path={pathD} />
                                    </circle>
                                )}
                            </g>
                        );
                    })}

                    {/* Live connection ghost line while dragging port */}
                    {connectingSource && connectionPointerWorld && (() => {
                        const sourceNode = nodeMap.get(connectingSource.nodeId);
                        if (!sourceNode) return null;

                        const x1 = sourceNode.x + NODE_WIDTH;
                        const y1 = sourceNode.y + NODE_HEIGHT / 2;
                        const x2 = connectionPointerWorld.x;
                        const y2 = connectionPointerWorld.y;

                        const d = Math.max(40, Math.abs(x2 - x1) * 0.5);
                        const ghostD = `M ${x1},${y1} C ${x1 + d},${y1} ${x2 - d},${y2} ${x2},${y2}`;

                        return (
                            <path
                                d={ghostD}
                                fill="none"
                                stroke="#f59e0b"
                                strokeWidth={2}
                                strokeDasharray="5 4"
                                className="animate-edge-flow"
                                markerEnd="url(#wf-edge-arrow-active)"
                            />
                        );
                    })()}
                </svg>

                {/* Absolutely-positioned node elements */}
                {nodes.map(node => {
                    const color = COLOR_TOKENS[node.color] || COLOR_TOKENS.amber;
                    const IconComponent = ICON_COMPONENT_MAP[node.icon] || Zap;
                    const isSelected = selectedNodeId === node.id;
                    const isHoveredTarget = hoveredTargetNodeId === node.id;

                    return (
                        <div
                            key={node.id}
                            data-node-id={node.id}
                            className={`workflow-node absolute rounded-[16px] transition-all duration-150 group ${
                                isSelected ? 'ring-2 ring-[#f59e0b] shadow-xl z-30' : 'hover:-translate-y-0.5 hover:shadow-lg z-10'
                            }`}
                            style={{
                                transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
                                width: NODE_WIDTH,
                                height: NODE_HEIGHT,
                                backgroundColor: 'rgba(255, 255, 255, 0.88)',
                                backdropFilter: 'blur(16px)',
                                WebkitBackdropFilter: 'blur(16px)',
                                border: isHoveredTarget
                                    ? '2px solid #f59e0b'
                                    : node.status === 'running'
                                    ? '2px solid #f59e0b'
                                    : node.status === 'done'
                                    ? '1.5px solid #0f9d74'
                                    : node.status === 'error'
                                    ? '1.5px solid #e5484d'
                                    : '1px solid rgba(22, 21, 40, 0.10)',
                                boxShadow: node.status === 'running'
                                    ? '0 0 24px -4px rgba(245, 158, 11, 0.40)'
                                    : '0 8px 24px -12px rgba(40, 36, 90, 0.18)',
                                cursor: draggingNodeId === node.id ? 'grabbing' : 'grab'
                            }}
                            onPointerDown={(e) => handleNodePointerDown(node.id, e)}
                            role="button"
                            tabIndex={0}
                            aria-label={`Workflow Node: ${node.label}, Category: ${node.category}`}
                        >
                            {/* 3px Top Accent Bar */}
                            <div
                                className="absolute top-0 left-0 right-0 h-[3px] rounded-t-[16px]"
                                style={{ backgroundColor: color.accent }}
                            />

                            {/* Floating Toolbar above selected node */}
                            {isSelected && (
                                <div
                                    className="floating-node-toolbar absolute -top-9 left-1/2 -translate-x-1/2 flex items-center gap-1 px-1.5 py-1 rounded-xl bg-white/95 border border-[rgba(22,21,40,0.12)] shadow-md z-50 animate-in fade-in zoom-in-95 duration-100"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <button
                                        type="button"
                                        onClick={() => onDuplicateNode(node.id)}
                                        title="Duplicate Node (Ctrl+D)"
                                        aria-label="Duplicate node"
                                        className="p-1 rounded-lg hover:bg-black/[0.05] text-[#6d6b80] hover:text-[#16151f] transition-colors"
                                    >
                                        <Copy size={12} />
                                    </button>
                                    <div className="w-px h-3 bg-[rgba(22,21,40,0.12)]" />
                                    <button
                                        type="button"
                                        onClick={() => onDeleteNode(node.id)}
                                        title="Delete Node (Del)"
                                        aria-label="Delete node"
                                        className="p-1 rounded-lg hover:bg-red-50 text-[#e5484d] transition-colors"
                                    >
                                        <Trash2 size={12} />
                                    </button>
                                </div>
                            )}

                            {/* Left Input Port */}
                            <div
                                className={`node-port absolute -left-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white border-2 flex items-center justify-center transition-transform hover:scale-125 z-20 ${
                                    isHoveredTarget ? 'scale-125 ring-4 ring-amber-300' : ''
                                }`}
                                style={{
                                    borderColor: color.accent,
                                    boxShadow: '0 2px 6px rgba(0,0,0,0.10)'
                                }}
                                title="Input connection port"
                                aria-label="Input port"
                            >
                                <div
                                    className="w-1.5 h-1.5 rounded-full transition-opacity group-hover:opacity-100 opacity-70"
                                    style={{ backgroundColor: color.accent }}
                                />
                            </div>

                            {/* Right Output Port */}
                            <div
                                className="node-port absolute -right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white border-2 flex items-center justify-center transition-transform hover:scale-125 cursor-crosshair z-20 group/port"
                                style={{
                                    borderColor: color.accent,
                                    boxShadow: '0 2px 6px rgba(0,0,0,0.10)'
                                }}
                                title="Drag to connect to another node"
                                aria-label="Output port"
                                onPointerDown={(e) => handleStartConnecting(node.id, e)}
                            >
                                <div
                                    className="w-1.5 h-1.5 rounded-full animate-port-breathe"
                                    style={{ backgroundColor: color.accent }}
                                />
                            </div>

                            {/* Node Body */}
                            <div className="px-3.5 pt-3 pb-2.5 flex items-center gap-2.5 h-full">
                                {/* Gradient Icon Tile */}
                                <div
                                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-sm transition-transform group-hover:scale-105"
                                    style={{
                                        background: `linear-gradient(135deg, ${color.bg}, white)`,
                                        border: `1px solid ${color.border}`
                                    }}
                                >
                                    <IconComponent size={16} className="text-[#16151f]" />
                                </div>

                                {/* Title & Subtitle */}
                                <div className="flex-1 min-w-0 pr-1">
                                    <div className="flex items-center justify-between gap-1">
                                        <span className="text-[12px] font-semibold text-[#16151f] truncate leading-tight">
                                            {node.label}
                                        </span>
                                        {/* Status Icon */}
                                        {node.status === 'running' && (
                                            <Loader2 size={12} className="text-[#f59e0b] animate-spin shrink-0" />
                                        )}
                                        {node.status === 'done' && (
                                            <CheckCircle2 size={12} className="text-[#0f9d74] shrink-0" />
                                        )}
                                        {node.status === 'error' && (
                                            <AlertCircle size={12} className="text-[#e5484d] shrink-0" />
                                        )}
                                    </div>
                                    <div className="text-[10px] text-[#6d6b80] truncate leading-tight mt-0.5">
                                        {node.subtitle || node.tool_id}
                                    </div>
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Empty State (Hides once nodes exist) */}
            {nodes.length === 0 && (
                <div
                    className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none z-10"
                    aria-live="polite"
                >
                    <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-3 shadow-glass">
                        <Sparkles size={28} className="text-[#d97706]" />
                    </div>
                    <h2 className="text-2xl font-serif text-[#16151f] font-normal tracking-wide mb-1">
                        Empty canvas
                    </h2>
                    <p className="text-xs text-[#6d6b80] max-w-sm">
                        Drag tools from below or describe a workflow in the chat
                    </p>
                </div>
            )}
        </div>
    );
};
