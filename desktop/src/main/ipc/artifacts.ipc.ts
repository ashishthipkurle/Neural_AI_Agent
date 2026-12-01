import { app, type IpcMain } from 'electron';
import path from 'node:path';
import {
    ArtifactManager,
    type ArtifactKind,
    type ArtifactReviewStatus,
    type CreateArtifactInput,
} from '../artifacts/ArtifactManager';

let artifactManagerSingleton: ArtifactManager | null = null;

export function getArtifactManager(): ArtifactManager {
    if (!artifactManagerSingleton) {
        const baseDir = path.join(app.getPath('userData'), 'shilpi-artifacts');
        artifactManagerSingleton = new ArtifactManager(baseDir);
    }
    return artifactManagerSingleton;
}

export function registerArtifactHandlers(ipcMain: IpcMain): void {
    const mgr = getArtifactManager();

    ipcMain.handle(
        'artifacts:list',
        async (
            _,
            params?: { workspaceRoot?: string | null; sessionId?: string; kind?: ArtifactKind }
        ) => mgr.list(params || {})
    );

    ipcMain.handle(
        'artifacts:get',
        async (_, params: { id: string; workspaceRoot?: string | null }) =>
            mgr.get(params.id, params.workspaceRoot)
    );

    ipcMain.handle('artifacts:create', async (_, input: CreateArtifactInput) => mgr.create(input));

    ipcMain.handle(
        'artifacts:update',
        async (
            _,
            params: { id: string; patch: Record<string, any>; workspaceRoot?: string | null }
        ) => mgr.update(params.id, params.patch, params.workspaceRoot)
    );

    ipcMain.handle(
        'artifacts:setStatus',
        async (
            _,
            params: { id: string; status: ArtifactReviewStatus; workspaceRoot?: string | null }
        ) => mgr.setStatus(params.id, params.status, params.workspaceRoot)
    );

    ipcMain.handle(
        'artifacts:delete',
        async (_, params: { id: string; workspaceRoot?: string | null }) => ({
            ok: mgr.delete(params.id, params.workspaceRoot),
        })
    );

    ipcMain.handle(
        'artifacts:addComment',
        async (
            _,
            params: {
                artifactId: string;
                workspaceRoot?: string | null;
                targetLabel: string;
                filePath?: string;
                lineStart?: number;
                lineEnd?: number;
                quote?: string;
                text: string;
                author?: 'user' | 'agent';
            }
        ) => mgr.addComment(params)
    );

    ipcMain.handle(
        'artifacts:resolveComment',
        async (
            _,
            params: {
                artifactId: string;
                commentId: string;
                status?: 'open' | 'resolved';
                workspaceRoot?: string | null;
            }
        ) => mgr.resolveComment(params)
    );

    ipcMain.handle(
        'artifacts:resolveAllOpenComments',
        async (_, params: { artifactId: string; workspaceRoot?: string | null }) =>
            mgr.resolveAllOpenComments(params.artifactId, params.workspaceRoot)
    );

    ipcMain.handle(
        'artifacts:deleteComment',
        async (
            _,
            params: { artifactId: string; commentId: string; workspaceRoot?: string | null }
        ) => mgr.deleteComment(params)
    );
}
