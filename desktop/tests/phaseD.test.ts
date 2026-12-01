import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    extractPlanBlock,
    parsePlanSections,
    formatReviewCommentsPrompt,
    buildApprovedPlanPrompt,
} from '../src/renderer/src/components/CodeEditor/artifactHelpers';
import { ArtifactManager } from '../src/main/artifacts/ArtifactManager';

function makeTmpDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // Best effort
    }
}

test('extractPlanBlock & parsePlanSections handle XML-wrapped Markdown and JSON plans', () => {
    const mdRaw = `Here is the proposed plan:
<implementation_plan>
### Objective
Add persistent session artifact viewer with inline comments.

### Files to Modify
- desktop/src/main/index.ts
- desktop/src/preload/index.ts

### New Files
- desktop/src/main/artifacts/ArtifactManager.ts

### Step-by-Step Plan
1. Create schema & store
2. Register IPC endpoints

### Verification Plan
Run npm run typecheck and node scripts/run-phaseD-tests.mjs.

### Risks & Rollback
Low risk; new additive IPC channels only.
</implementation_plan>`;

    const ext = extractPlanBlock(mdRaw);
    assert.equal(ext.hasExplicitBlock, true);
    assert.ok(!ext.planText.includes('Here is the proposed plan'));

    const parsed = parsePlanSections(ext.planText);
    assert.ok(parsed.objective.includes('persistent session artifact viewer'));
    assert.deepEqual(parsed.filesToModify, ['desktop/src/main/index.ts', 'desktop/src/preload/index.ts']);
    assert.deepEqual(parsed.newFiles, ['desktop/src/main/artifacts/ArtifactManager.ts']);
    assert.equal(parsed.steps.length, 2);
    assert.ok(parsed.testPlan.includes('run-phaseD-tests.mjs'));
    assert.ok(parsed.risks.includes('Low risk'));

    const jsonParsed = parsePlanSections(
        JSON.stringify({
            objective: 'Refactor auth',
            files_to_modify: ['auth.ts'],
            new_files: ['auth.test.ts'],
            steps: ['Extract token verifier'],
            test_plan: 'pytest tests/',
            risk_level: 'medium',
        })
    );
    assert.equal(jsonParsed.objective, 'Refactor auth');
    assert.deepEqual(jsonParsed.filesToModify, ['auth.ts']);
    assert.deepEqual(jsonParsed.newFiles, ['auth.test.ts']);
    assert.equal(jsonParsed.risks, 'medium');
});

test('ArtifactManager: persistent storage across reloads, filtering, and status updates', () => {
    const tmpBase = makeTmpDir('shilpi-art-base-');
    const wsA = 'D:\\Workspaces\\ProjectAlpha';
    try {
        const mgr1 = new ArtifactManager(tmpBase);
        const plan = mgr1.create({
            sessionId: 'sess-1',
            workspaceRoot: wsA,
            kind: 'plan',
            title: 'Plan: Add Caching',
            content: '### Objective\nAdd LRU cache.',
            metadata: { originalPrompt: 'Add LRU cache to fetchData' },
            turnId: 'turn-1',
        });
        assert.equal(plan.status, 'pending_review');

        const diffArt = mgr1.create({
            sessionId: 'sess-1',
            workspaceRoot: wsA,
            kind: 'diff',
            title: 'Diff (1 file)',
            content: '+const cache = new Map()',
            diffFiles: [{ filePath: 'src/cache.ts', relPath: 'src/cache.ts', added: 5, removed: 0, diff: '+export const cache = new Map();' }],
            turnId: 'turn-2',
        });

        mgr1.create({
            sessionId: 'sess-2',
            workspaceRoot: wsA,
            kind: 'test_result',
            title: 'Tests: 12 passed, 0 failed',
            content: 'All 12 tests green',
        });

        mgr1.create({
            sessionId: 'sess-2',
            workspaceRoot: wsA,
            kind: 'screenshot',
            title: 'UI Preview.png',
            content: 'Screenshot capture',
            mediaUrl: 'data:image/png;base64,AAAA',
        });

        // Reload fresh manager from disk to verify persistence
        const mgr2 = new ArtifactManager(tmpBase);
        const allWs = mgr2.list({ workspaceRoot: wsA });
        assert.equal(allWs.length, 4);

        const sess1Items = mgr2.list({ workspaceRoot: wsA, sessionId: 'sess-1' });
        assert.equal(sess1Items.length, 2);

        const diffsOnly = mgr2.list({ workspaceRoot: wsA, kind: 'diff' });
        assert.equal(diffsOnly.length, 1);
        assert.equal(diffsOnly[0].id, diffArt.id);

        const updatedPlan = mgr2.setStatus(plan.id, 'approved', wsA);
        assert.equal(updatedPlan?.status, 'approved');

        const deleted = mgr2.delete(diffArt.id, wsA);
        assert.equal(deleted, true);
        assert.equal(mgr2.get(diffArt.id, wsA), null);
    } finally {
        cleanupDir(tmpBase);
    }
});

test('ArtifactManager: inline review comments, prompt formatting, resolution, and plan approval prompt', () => {
    const tmpBase = makeTmpDir('shilpi-art-cmt-');
    const ws = 'D:\\Workspaces\\Beta';
    try {
        const mgr = new ArtifactManager(tmpBase);
        const art = mgr.create({
            sessionId: 'sess-review',
            workspaceRoot: ws,
            kind: 'plan',
            title: 'Plan: Auth Middleware',
            content: '### Step-by-Step Plan\n1. Validate JWT header\n2. Attach user to req',
            metadata: { originalPrompt: 'Implement JWT middleware' },
        });

        const withC1 = mgr.addComment({
            artifactId: art.id,
            workspaceRoot: ws,
            targetLabel: 'Step 1',
            filePath: 'src/middleware/auth.ts',
            lineStart: 3,
            quote: '1. Validate JWT header',
            text: 'Also reject expired tokens with HTTP 401.',
        });
        assert.equal(withC1?.comments.length, 1);

        const withC2 = mgr.addComment({
            artifactId: art.id,
            workspaceRoot: ws,
            targetLabel: 'Step 2',
            lineStart: 4,
            quote: '2. Attach user to req',
            text: 'Use req.locals instead of mutating req directly.',
        });
        assert.equal(withC2?.comments.length, 2);

        // Resolve second comment; prompt should only include open comment #1
        const c2Id = withC2!.comments[1].id;
        const resolvedOne = mgr.resolveComment({
            artifactId: art.id,
            commentId: c2Id,
            status: 'resolved',
            workspaceRoot: ws,
        });
        assert.ok(resolvedOne);

        const feedbackPrompt = formatReviewCommentsPrompt(resolvedOne!, undefined, 'Keep dependencies minimal.');
        assert.ok(feedbackPrompt.includes('src/middleware/auth.ts · L3 · Step 1'));
        assert.ok(feedbackPrompt.includes('Also reject expired tokens with HTTP 401.'));
        assert.ok(!feedbackPrompt.includes('Use req.locals instead'));
        assert.ok(feedbackPrompt.includes('Keep dependencies minimal.'));

        const approvedPrompt = buildApprovedPlanPrompt('Implement JWT middleware', resolvedOne!);
        assert.ok(approvedPrompt.includes('APPROVED your implementation plan'));
        assert.ok(approvedPrompt.includes('Implement JWT middleware'));
        assert.ok(approvedPrompt.includes('Also reject expired tokens with HTTP 401.'));

        const allResolved = mgr.resolveAllOpenComments(art.id, ws);
        assert.equal(allResolved?.comments.every((c) => c.status === 'resolved'), true);

        const afterDel = mgr.deleteComment({ artifactId: art.id, commentId: c2Id, workspaceRoot: ws });
        assert.equal(afterDel?.comments.length, 1);
    } finally {
        cleanupDir(tmpBase);
    }
});
