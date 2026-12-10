import test from 'node:test';
import assert from 'node:assert/strict';

// Import workflow types and logic
import {
    CATEGORIES,
    TOOL_CARDS,
    COLOR_TOKENS,
    NODE_CONFIG_SCHEMAS
} from '../../src/renderer/src/components/Workflow/types.ts';

import {
    buildLocalGraphFromDescription,
    runClientWorkflowSimulation
} from '../../src/renderer/src/components/Workflow/workflowApi.ts';

test('Workflow Agent Test Suite', async (t) => {
    await t.test('1. Tool Catalog & Category Coverage', () => {
        assert.equal(CATEGORIES.length, 10, 'Must have 10 categories (All + 9 distinct types)');
        assert.equal(TOOL_CARDS.length, 18, 'Must have 18 tools matching EXECUTOR_REGISTRY');

        const toolIds = TOOL_CARDS.map(t => t.id);
        const expectedTools = [
            'trigger_cron', 'trigger_event',
            'email_read', 'email_send',
            'task_create', 'task_update',
            'calendar_event', 'calendar_check',
            'web_search', 'web_scrape',
            'file_read', 'file_write',
            'notify', 'condition', 'delay',
            'agent_general', 'agent_coder', 'agent_trader'
        ];

        for (const expected of expectedTools) {
            assert.ok(toolIds.includes(expected), `Tool ${expected} must exist in TOOL_CARDS`);
            assert.ok(NODE_CONFIG_SCHEMAS[expected] !== undefined, `Config schema for ${expected} must be defined`);
        }
    });

    await t.test('2. Light Theme Color Tokens', () => {
        const requiredColors = ['amber', 'blue', 'green', 'purple', 'cyan', 'orange', 'red', 'violet', 'emerald', 'slate'];
        for (const col of requiredColors) {
            const token = COLOR_TOKENS[col];
            assert.ok(token, `Color token ${col} must exist`);
            assert.ok(token.accent.startsWith('#'), `${col}.accent must be a valid hex color`);
            assert.ok(token.bg.includes('rgba'), `${col}.bg must have soft transparency for glass surface`);
        }
    });

    await t.test('3. Canvas Coordinate Math & Cursor-Anchored Zoom', () => {
        const pan = { x: 100, y: 50 };
        const scale = 1.25;

        // screenToWorld formula: (screen - pan) / scale
        const screenX = 350;
        const screenY = 300;
        const worldX = (screenX - pan.x) / scale; // (350 - 100) / 1.25 = 200
        const worldY = (screenY - pan.y) / scale; // (300 - 50) / 1.25 = 200

        assert.equal(worldX, 200);
        assert.equal(worldY, 200);

        // Zoom centered around cursor:
        // world point under cursor must remain invariant after scale change
        const factor = 1.2;
        const newScale = Math.min(1.7, Math.max(0.45, scale * factor)); // 1.5
        const newPanX = screenX - worldX * newScale; // 350 - 200 * 1.5 = 50
        const newPanY = screenY - worldY * newScale; // 300 - 200 * 1.5 = 0

        const recomputedWorldX = (screenX - newPanX) / newScale;
        const recomputedWorldY = (screenY - newPanY) / newScale;

        assert.ok(Math.abs(recomputedWorldX - worldX) < 0.0001, 'Cursor worldX invariant under zoom');
        assert.ok(Math.abs(recomputedWorldY - worldY) < 0.0001, 'Cursor worldY invariant under zoom');

        // Node drag delta invariant in world space
        const clientDeltaX = 50;
        const worldDeltaX = clientDeltaX / newScale;
        assert.ok(worldDeltaX > 0, 'World delta correctly scaled');
    });

    await t.test('4. Smooth Cubic Bezier & Port Calculations', () => {
        const nodeA = { x: 100, y: 100 };
        const nodeB = { x: 400, y: 220 };
        const NODE_WIDTH = 194;
        const NODE_HEIGHT = 74;

        const x1 = nodeA.x + NODE_WIDTH; // 294
        const y1 = nodeA.y + NODE_HEIGHT / 2; // 137
        const x2 = nodeB.x; // 400
        const y2 = nodeB.y + NODE_HEIGHT / 2; // 257

        const d = Math.max(40, Math.abs(x2 - x1) * 0.5); // max(40, 53) = 53
        assert.equal(d, 53);

        const pathD = `M ${x1},${y1} C ${x1 + d},${y1} ${x2 - d},${y2} ${x2},${y2}`;
        assert.equal(pathD, 'M 294,137 C 347,137 347,257 400,257');
    });

    await t.test('5. Edge Connection Rules (Self-loops & Duplicates)', () => {
        const edges = [
            { id: 'e1', from: 'node-1', to: 'node-2' }
        ];

        // Function that replicates handleAddEdge validation
        const validateAddEdge = (from, to) => {
            if (from === to) return false; // Reject self-loop
            if (edges.some(e => e.from === from && e.to === to)) return false; // Reject duplicate
            return true;
        };

        assert.equal(validateAddEdge('node-1', 'node-1'), false, 'Self-loops must be rejected');
        assert.equal(validateAddEdge('node-1', 'node-2'), false, 'Duplicate edges must be rejected');
        assert.equal(validateAddEdge('node-2', 'node-3'), true, 'Valid new edge accepted');
    });

    await t.test('6. Text-to-Graph Natural Language Planner', () => {
        const prompt = 'Every morning read unread emails, summarize them with an AI agent, and send a notification';
        const plan = buildLocalGraphFromDescription(prompt);

        assert.equal(plan.success, true);
        assert.ok(plan.nodes.length >= 4, 'Must create at least 4 nodes for the multi-step request');

        const toolIds = plan.nodes.map(n => n.tool_id);
        assert.ok(toolIds.includes('trigger_cron'), 'Must include cron trigger for "Every morning"');
        assert.ok(toolIds.includes('email_read'), 'Must include email_read for "read emails"');
        assert.ok(toolIds.includes('agent_general'), 'Must include agent_general for "summarize with AI"');
        assert.ok(toolIds.includes('notify'), 'Must include notify for "send notification"');

        assert.equal(plan.edges.length, plan.nodes.length - 1, 'Nodes must be connected sequentially');

        // Check non-colliding layout
        for (let i = 0; i < plan.nodes.length - 1; i++) {
            assert.ok(plan.nodes[i + 1].x > plan.nodes[i].x || plan.nodes[i + 1].y !== plan.nodes[i].y, 'Nodes must have non-overlapping coordinates');
        }
    });

    await t.test('7. Execution Simulator & Abort Signal', async () => {
        const testNodes = [
            { id: 'n1', type: 'trigger', label: 'Trigger', tool_id: 'trigger_event', x: 0, y: 0, color: 'amber' },
            { id: 'n2', type: 'action', label: 'Search', tool_id: 'web_search', x: 200, y: 0, color: 'cyan' },
            { id: 'n3', type: 'action', label: 'Alert', tool_id: 'notify', x: 400, y: 0, color: 'red' }
        ];
        const testEdges = [
            { id: 'e1', from: 'n1', to: 'n2' },
            { id: 'e2', from: 'n2', to: 'n3' }
        ];

        const started = [];
        const completed = [];
        let finished = false;

        const controller = new AbortController();

        const cancel = runClientWorkflowSimulation(
            testNodes,
            testEdges,
            {
                onNodeStart: (id) => started.push(id),
                onNodeComplete: (id) => completed.push(id),
                onNodeError: () => {},
                onEdgePulse: () => {},
                onFinish: () => { finished = true; }
            },
            controller.signal
        );

        // Wait for first node to start
        await new Promise(r => setTimeout(r, 100));
        assert.ok(started.includes('n1'), 'n1 started execution');

        // Abort while running
        controller.abort();
        cancel();

        await new Promise(r => setTimeout(r, 100));
        assert.ok(!completed.includes('n3'), 'n3 was aborted before execution');
    });
});
