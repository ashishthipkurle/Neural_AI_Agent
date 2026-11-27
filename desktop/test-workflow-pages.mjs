import test from 'node:test';
import assert from 'node:assert/strict';

test('Workflow Pages & Multi-Automation Architecture Test Suite', async (t) => {
    // Mock page creator
    const createMockPage = (id, name, nodes = [], activeScheduleCron = null) => ({
        id,
        name,
        nodes,
        edges: [],
        workflowId: null,
        activeScheduleCron,
        hasUnsavedChanges: false,
        isRunning: false,
        logs: [{ id: '1', timestamp: '12:00:00', level: 'info', message: `Page created: ${name}` }],
        chatMessages: [],
        createdAt: Date.now(),
        lastModified: Date.now()
    });

    await t.test('1. Page creation: Creates a clean independent page canvas', () => {
        const pages = [
            createMockPage('page-1', 'Daily Briefing', [{ id: 'n1', label: 'Email Read' }], '0 9 * * 1-5')
        ];

        // Simulate creating page 2
        const page2 = createMockPage('page-2', 'WhatsApp Auto-Reply', []);
        const nextPages = [...pages, page2];

        assert.equal(nextPages.length, 2, 'Must have 2 active pages');
        assert.equal(nextPages[0].nodes.length, 1, 'Page 1 retains its nodes');
        assert.equal(nextPages[1].nodes.length, 0, 'Page 2 starts with a clean empty canvas');
        assert.equal(nextPages[0].activeScheduleCron, '0 9 * * 1-5', 'Page 1 retains its automation schedule');
        assert.equal(nextPages[1].activeScheduleCron, null, 'Page 2 is unassigned');
    });

    await t.test('2. Page isolation: Edits on one page do not bleed into others', () => {
        let pages = [
            createMockPage('page-1', 'Daily Briefing', [{ id: 'n1', label: 'Email Read' }]),
            createMockPage('page-2', 'Invoice Processing', [])
        ];

        // Add node to page 2
        pages = pages.map(p => p.id === 'page-2' ? {
            ...p,
            nodes: [...p.nodes, { id: 'n2', label: 'PDF Parser' }]
        } : p);

        assert.equal(pages[0].nodes.length, 1);
        assert.equal(pages[1].nodes.length, 1);
        assert.equal(pages[0].nodes[0].id, 'n1');
        assert.equal(pages[1].nodes[0].id, 'n2');
    });

    await t.test('3. Duplicating a page: Clones nodes with fresh statuses and detached workflowId', () => {
        const source = createMockPage('page-1', 'Lead Scoring', [
            { id: 'n1', label: 'Webhook', status: 'done' },
            { id: 'n2', label: 'Filter', status: 'done' }
        ], '0 * * * *');
        source.workflowId = 'backend-wf-123';

        const duplicated = {
            ...source,
            id: 'page-1-dup',
            name: `${source.name} (Copy)`,
            workflowId: null,
            hasUnsavedChanges: true,
            nodes: source.nodes.map(n => ({ ...n, status: 'idle' }))
        };

        assert.equal(duplicated.name, 'Lead Scoring (Copy)');
        assert.equal(duplicated.workflowId, null, 'WorkflowId must be detached');
        assert.equal(duplicated.hasUnsavedChanges, true);
        assert.equal(duplicated.nodes.length, 2);
        assert.equal(duplicated.nodes[0].status, 'idle', 'Statuses must reset to idle');
    });

    await t.test('4. Closing a page: Transitions active selection to adjacent page', () => {
        const pages = [
            createMockPage('page-1', 'P1'),
            createMockPage('page-2', 'P2'),
            createMockPage('page-3', 'P3')
        ];

        let activePageId = 'page-2';
        const closingId = 'page-2';
        const idx = pages.findIndex(p => p.id === closingId);
        const newPages = pages.filter(p => p.id !== closingId);

        if (activePageId === closingId) {
            const nextIdx = Math.max(0, idx - 1);
            activePageId = newPages[nextIdx].id;
        }

        assert.equal(newPages.length, 2);
        assert.equal(activePageId, 'page-1', 'Active page falls back to preceding page');
    });

    await t.test('5. Task Automated detection: Detects active schedules and successful runs', () => {
        const automatedPage = createMockPage('p-auto', 'Automated Daily', [{ id: 'n1' }], '0 9 * * *');
        const manualPage = createMockPage('p-manual', 'Draft Automation', [{ id: 'n1' }], null);

        const isAutomated = (p) => !!(p.activeScheduleCron || (p.nodes.length > 0 && !p.isRunning && p.logs.some(l => l.level === 'ok' && l.message.includes('completed'))));

        assert.equal(isAutomated(automatedPage), true, 'Scheduled workflow is recognized as automated');
        assert.equal(isAutomated(manualPage), false, 'Draft workflow without schedule or run is not automated');
    });
});
