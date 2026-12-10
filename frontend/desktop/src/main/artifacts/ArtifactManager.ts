import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type ArtifactKind =
    | 'plan'
    | 'task_list'
    | 'diff'
    | 'walkthrough'
    | 'test_result'
    | 'screenshot'
    | 'browser_recording';

export type ArtifactReviewStatus = 'draft' | 'pending_review' | 'approved' | 'changes_requested';

export interface ArtifactComment {
    id: string;
    targetLabel: string;
    filePath?: string;
    lineStart?: number;
    lineEnd?: number;
    quote?: string;
    text: string;
    author: 'user' | 'agent';
    status: 'open' | 'resolved';
    createdAt: number;
}

export interface ArtifactDiffFile {
    filePath: string;
    relPath?: string;
    isNew?: boolean;
    added: number;
    removed: number;
    diff: string;
}

export interface ArtifactRecord {
    id: string;
    sessionId: string;
    workspaceRoot?: string | null;
    kind: ArtifactKind;
    title: string;
    summary?: string;
    content: string;
    status?: ArtifactReviewStatus;
    diffFiles?: ArtifactDiffFile[];
    mediaUrl?: string;
    metadata?: Record<string, any>;
    comments: ArtifactComment[];
    turnId?: string;
    createdAt: number;
    updatedAt: number;
}

function getWorkspaceArtifactFileKey(workspaceRoot?: string | null): string {
    if (!workspaceRoot || !workspaceRoot.trim()) return 'global';
    const normalized = path.resolve(workspaceRoot).replace(/\\/g, '/').toLowerCase();
    return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

export interface CreateArtifactInput {
    id?: string;
    sessionId: string;
    workspaceRoot?: string | null;
    kind: ArtifactKind;
    title: string;
    summary?: string;
    content: string;
    status?: ArtifactReviewStatus;
    diffFiles?: ArtifactDiffFile[];
    mediaUrl?: string;
    metadata?: Record<string, any>;
    turnId?: string;
}

export class ArtifactManager {
    private readonly baseDir: string;

    constructor(baseDir: string) {
        this.baseDir = baseDir;
        fs.mkdirSync(this.baseDir, { recursive: true });
    }

    private workspaceFile(workspaceRoot?: string | null): string {
        return path.join(this.baseDir, `${getWorkspaceArtifactFileKey(workspaceRoot)}.json`);
    }

    private readAllForWorkspace(workspaceRoot?: string | null): ArtifactRecord[] {
        const fp = this.workspaceFile(workspaceRoot);
        try {
            if (!fs.existsSync(fp)) return [];
            const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
            return Array.isArray(parsed?.artifacts) ? parsed.artifacts : [];
        } catch {
            return [];
        }
    }

    private writeAllForWorkspace(workspaceRoot: string | null | undefined, artifacts: ArtifactRecord[]): void {
        fs.mkdirSync(this.baseDir, { recursive: true });
        const fp = this.workspaceFile(workspaceRoot);
        // Keep up to 250 most recent artifacts per workspace to avoid unbounded growth
        const trimmed = artifacts
            .slice()
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 250);
        fs.writeFileSync(fp, JSON.stringify({ artifacts: trimmed }, null, 2), 'utf-8');
    }

    list(params: {
        workspaceRoot?: string | null;
        sessionId?: string;
        kind?: ArtifactKind;
    } = {}): ArtifactRecord[] {
        let items = this.readAllForWorkspace(params.workspaceRoot);
        if (params.sessionId) {
            items = items.filter((a) => a.sessionId === params.sessionId);
        }
        if (params.kind) {
            items = items.filter((a) => a.kind === params.kind);
        }
        return items.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    get(id: string, workspaceRoot?: string | null): ArtifactRecord | null {
        const all = this.readAllForWorkspace(workspaceRoot);
        return all.find((a) => a.id === id) || null;
    }

    create(input: CreateArtifactInput): ArtifactRecord {
        const all = this.readAllForWorkspace(input.workspaceRoot);
        const now = Date.now();
        const existingIdx = input.id ? all.findIndex((a) => a.id === input.id) : -1;

        const record: ArtifactRecord = {
            id: input.id || `art-${now}-${crypto.randomUUID().slice(0, 6)}`,
            sessionId: input.sessionId || 'default',
            workspaceRoot: input.workspaceRoot ?? null,
            kind: input.kind,
            title: (input.title || input.kind).trim(),
            summary: input.summary,
            content: input.content || '',
            status: input.status ?? (input.kind === 'plan' ? 'pending_review' : undefined),
            diffFiles: input.diffFiles,
            mediaUrl: input.mediaUrl,
            metadata: input.metadata,
            comments: existingIdx >= 0 ? all[existingIdx].comments : [],
            turnId: input.turnId,
            createdAt: existingIdx >= 0 ? all[existingIdx].createdAt : now,
            updatedAt: now,
        };

        const next = existingIdx >= 0
            ? all.map((a, idx) => (idx === existingIdx ? record : a))
            : [record, ...all];
        this.writeAllForWorkspace(input.workspaceRoot, next);
        return record;
    }

    update(
        id: string,
        patch: Partial<Pick<ArtifactRecord, 'title' | 'summary' | 'content' | 'status' | 'diffFiles' | 'mediaUrl' | 'metadata'>>,
        workspaceRoot?: string | null
    ): ArtifactRecord | null {
        const all = this.readAllForWorkspace(workspaceRoot);
        let updated: ArtifactRecord | null = null;
        const next = all.map((a) => {
            if (a.id !== id) return a;
            updated = {
                ...a,
                ...patch,
                updatedAt: Date.now(),
            };
            return updated;
        });
        if (!updated) return null;
        this.writeAllForWorkspace(workspaceRoot, next);
        return updated;
    }

    setStatus(id: string, status: ArtifactReviewStatus, workspaceRoot?: string | null): ArtifactRecord | null {
        return this.update(id, { status }, workspaceRoot);
    }

    delete(id: string, workspaceRoot?: string | null): boolean {
        const all = this.readAllForWorkspace(workspaceRoot);
        const next = all.filter((a) => a.id !== id);
        if (next.length === all.length) return false;
        this.writeAllForWorkspace(workspaceRoot, next);
        return true;
    }

    addComment(params: {
        artifactId: string;
        workspaceRoot?: string | null;
        targetLabel: string;
        filePath?: string;
        lineStart?: number;
        lineEnd?: number;
        quote?: string;
        text: string;
        author?: 'user' | 'agent';
    }): ArtifactRecord | null {
        const all = this.readAllForWorkspace(params.workspaceRoot);
        let updated: ArtifactRecord | null = null;
        const comment: ArtifactComment = {
            id: `cmt-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
            targetLabel: params.targetLabel || 'General',
            filePath: params.filePath,
            lineStart: params.lineStart,
            lineEnd: params.lineEnd,
            quote: params.quote,
            text: params.text.trim(),
            author: params.author || 'user',
            status: 'open',
            createdAt: Date.now(),
        };
        if (!comment.text) return null;

        const next = all.map((a) => {
            if (a.id !== params.artifactId) return a;
            updated = {
                ...a,
                comments: [...(a.comments || []), comment],
                updatedAt: Date.now(),
            };
            return updated;
        });
        if (!updated) return null;
        this.writeAllForWorkspace(params.workspaceRoot, next);
        return updated;
    }

    resolveComment(params: {
        artifactId: string;
        commentId: string;
        status?: 'open' | 'resolved';
        workspaceRoot?: string | null;
    }): ArtifactRecord | null {
        const all = this.readAllForWorkspace(params.workspaceRoot);
        let updated: ArtifactRecord | null = null;
        const next = all.map((a) => {
            if (a.id !== params.artifactId) return a;
            updated = {
                ...a,
                comments: a.comments.map((c) =>
                    c.id === params.commentId ? { ...c, status: params.status || 'resolved' } : c
                ),
                updatedAt: Date.now(),
            };
            return updated;
        });
        if (!updated) return null;
        this.writeAllForWorkspace(params.workspaceRoot, next);
        return updated;
    }

    resolveAllOpenComments(artifactId: string, workspaceRoot?: string | null): ArtifactRecord | null {
        const all = this.readAllForWorkspace(workspaceRoot);
        let updated: ArtifactRecord | null = null;
        const next = all.map((a) => {
            if (a.id !== artifactId) return a;
            updated = {
                ...a,
                comments: a.comments.map((c) =>
                    c.status === 'open' ? { ...c, status: 'resolved' } : c
                ),
                updatedAt: Date.now(),
            };
            return updated;
        });
        if (!updated) return null;
        this.writeAllForWorkspace(workspaceRoot, next);
        return updated;
    }

    deleteComment(params: {
        artifactId: string;
        commentId: string;
        workspaceRoot?: string | null;
    }): ArtifactRecord | null {
        const all = this.readAllForWorkspace(params.workspaceRoot);
        let updated: ArtifactRecord | null = null;
        const next = all.map((a) => {
            if (a.id !== params.artifactId) return a;
            updated = {
                ...a,
                comments: a.comments.filter((c) => c.id !== params.commentId),
                updatedAt: Date.now(),
            };
            return updated;
        });
        if (!updated) return null;
        this.writeAllForWorkspace(params.workspaceRoot, next);
        return updated;
    }
}
