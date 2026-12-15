import { isSamePath } from './workspaceTreeHelpers';
import { getLanguageForFile } from '../../lib/languageMap';
import { safeSet, safeGet } from '../../lib/safeStorage';
import type { AgentChatSession } from './codeAgentTypes';
import type { PatchEntry } from './editor-core/types';
import type { CodeProjectPage } from './ProjectPagesTabBar';

export interface OpenFile {
    path: string;
    name: string;
    content: string;
    language: string;
    modified: boolean;
    isDiff?: boolean;
    diffOriginal?: string;
    diffModified?: string;
    diffStaged?: boolean;
    isBinary?: boolean;
    isLargeReadOnly?: boolean;
    fileSizeBytes?: number;
    chunkOffsetBytes?: number;
}

export function createDefaultSession(title?: string, model?: string): AgentChatSession {
    return {
        id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: title || 'Chat 1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        timeline: [
            {
                id: 'init',
                role: 'assistant',
                timestamp: Date.now(),
                content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.'
            }
        ],
        model: model || 'qwen2.5-coder:7b'
    };
}

export function hasMeaningfulChatHistory(sessions?: AgentChatSession[] | null): boolean {
    if (!Array.isArray(sessions) || sessions.length === 0) return false;
    if (sessions.length > 1) return true;
    const only = sessions[0];
    if (!only) return false;
    if (only.title && only.title !== 'Chat 1') return true;
    const tl = Array.isArray(only.timeline) ? only.timeline : [];
    if (tl.length > 1) return true;
    if (tl.length === 1 && tl[0].id !== 'init') return true;
    return false;
}

let workbenchBackupTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWorkbenchPatch: {
    projectPages?: CodeProjectPage[];
    activeProjectPageId?: string;
    chatsByKey?: Record<string, unknown>;
} = {};

export function scheduleWorkbenchDiskSync(patch: {
    projectPages?: CodeProjectPage[];
    activeProjectPageId?: string;
    chatsByKey?: Record<string, unknown>;
}): void {
    const saveFn = (window as any)?.electronAPI?.system?.saveWorkbenchState;
    if (typeof saveFn !== 'function') return;

    if (Array.isArray(patch.projectPages) && patch.projectPages.length > 0) {
        pendingWorkbenchPatch.projectPages = patch.projectPages;
    }
    if (typeof patch.activeProjectPageId === 'string' && patch.activeProjectPageId) {
        pendingWorkbenchPatch.activeProjectPageId = patch.activeProjectPageId;
    }
    if (patch.chatsByKey && Object.keys(patch.chatsByKey).length > 0) {
        pendingWorkbenchPatch.chatsByKey = {
            ...(pendingWorkbenchPatch.chatsByKey || {}),
            ...patch.chatsByKey,
        };
    }

    if (workbenchBackupTimer) clearTimeout(workbenchBackupTimer);
    workbenchBackupTimer = setTimeout(() => {
        workbenchBackupTimer = null;
        const payload = pendingWorkbenchPatch;
        pendingWorkbenchPatch = {};
        void Promise.resolve(saveFn(payload)).catch(() => undefined);
    }, 350);
}

function collectLocalMeaningfulChatEntries(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (
                !k ||
                (!k.startsWith('neural_code_chats_path_') &&
                    !k.startsWith('neural_code_chats_name_') &&
                    !k.startsWith('neural_code_chat_sessions_'))
            ) {
                continue;
            }
            const raw = safeGet(k);
            if (!raw) continue;
            try {
                const parsed = JSON.parse(raw);
                if (hasMeaningfulChatHistory(parsed?.sessions)) {
                    out[k] = parsed;
                }
            } catch {}
        }
    } catch {}
    return out;
}

export async function hydrateWorkbenchStateFromDisk(hadLocalPages: boolean): Promise<{
    restoredPages: CodeProjectPage[] | null;
    restoredActiveId: string | null;
    backfilledChats: boolean;
}> {
    const loadFn = (window as any)?.electronAPI?.system?.loadWorkbenchState;
    if (typeof loadFn !== 'function') {
        return { restoredPages: null, restoredActiveId: null, backfilledChats: false };
    }
    try {
        const disk = await loadFn();
        let backfilledChats = false;
        const diskChats = disk?.chatsByKey && typeof disk.chatsByKey === 'object' ? disk.chatsByKey : {};
        for (const [k, rawVal] of Object.entries(diskChats)) {
            if (
                !k.startsWith('neural_code_chats_path_') &&
                !k.startsWith('neural_code_chats_name_') &&
                !k.startsWith('neural_code_chat_sessions_')
            ) {
                continue;
            }
            const parsedDisk = typeof rawVal === 'string' ? (() => { try { return JSON.parse(rawVal); } catch { return null; } })() : rawVal;
            if (!hasMeaningfulChatHistory(parsedDisk?.sessions)) continue;

            let localMeaningful = false;
            const localRaw = safeGet(k);
            if (localRaw) {
                try {
                    const localParsed = JSON.parse(localRaw);
                    localMeaningful = hasMeaningfulChatHistory(localParsed?.sessions);
                } catch {}
            }
            if (!localMeaningful) {
                const serialized = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal);
                if (safeSet(k, serialized)) {
                    backfilledChats = true;
                }
            }
        }

        let restoredPages: CodeProjectPage[] | null = null;
        let restoredActiveId: string | null = null;
        if (!hadLocalPages && Array.isArray(disk?.projectPages) && disk.projectPages.length > 0) {
            restoredPages = disk.projectPages as CodeProjectPage[];
            restoredActiveId =
                typeof disk.activeProjectPageId === 'string' &&
                restoredPages.some((p) => p.id === disk.activeProjectPageId)
                    ? disk.activeProjectPageId
                    : restoredPages[0].id;
            safeSet('neural_code_project_pages', JSON.stringify(restoredPages));
            if (restoredActiveId) {
                safeSet('neural_code_active_project_id', restoredActiveId);
            }
        } else if (hadLocalPages) {
            // Back up existing origin pages & chats to userData JSON cleanly
            const rawPages = safeGet('neural_code_project_pages');
            const parsedPages = rawPages ? (() => { try { return JSON.parse(rawPages); } catch { return null; } })() : null;
            const activeId = safeGet('neural_code_active_project_id') || undefined;
            const localChats = collectLocalMeaningfulChatEntries();
            if ((Array.isArray(parsedPages) && parsedPages.length > 0) || Object.keys(localChats).length > 0) {
                scheduleWorkbenchDiskSync({
                    projectPages: Array.isArray(parsedPages) ? parsedPages : undefined,
                    activeProjectPageId: activeId,
                    chatsByKey: localChats,
                });
            }
        }

        return { restoredPages, restoredActiveId, backfilledChats };
    } catch {
        return { restoredPages: null, restoredActiveId: null, backfilledChats: false };
    }
}

export function serializeOpenFileForStorage(f: {
    name: string;
    path: string;
    language?: string;
    content?: string;
    modified?: boolean;
}, projectRoot?: string | null) {
    const isScratch =
        !projectRoot ||
        f.path.startsWith('unsaved/') ||
        f.path.startsWith('scratch:') ||
        f.path.startsWith('untitled');
    const keepContent = (isScratch || !!f.modified) && !f.path.startsWith('diff://');
    return {
        name: f.name,
        path: f.path,
        language: f.language,
        ...(keepContent && typeof f.content === 'string'
            ? { content: f.content.slice(0, 200000), modified: !!f.modified }
            : {}),
    };
}

export function hydrateFilesAndPendingPatches(
    baseFiles: OpenFile[],
    sessions: AgentChatSession[],
    activeSessId: string,
    pageId?: string,
    projectRoot?: string | null
): {
    files: OpenFile[];
    patches: PatchEntry[];
    changedSet: Set<string>;
    changedLinesMap: Record<string, number[]>;
} {
    const files = baseFiles.map((f) => ({ ...f }));
    const patches: PatchEntry[] = [];
    const seenPatchKeys = new Set<string>();

    // 1. Load saved pendingPatches for this workspace if available
    if (pageId) {
        try {
            const raw = safeGet(`neural_code_pending_patches_${pageId}`);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    for (const p of parsed) {
                        if (!p?.filePath || typeof p.patchedContent !== 'string') continue;
                        const k = p.filePath.replace(/\\/g, '/').toLowerCase();
                        if (seenPatchKeys.has(k)) continue;
                        seenPatchKeys.add(k);
                        patches.push(p as PatchEntry);
                    }
                }
            }
        } catch {}
    }

    // 2. Fallback/supplement: inspect active session turns newest -> oldest for latest unaccepted changes
    const activeSess = sessions.find((s) => s.id === activeSessId) || sessions[0];
    const turns = (activeSess?.timeline || []).filter((t) => t.role === 'turn');
    const settledKeys = new Set<string>();
    for (let ti = turns.length - 1; ti >= 0; ti--) {
        const turn = turns[ti];
        for (const fc of turn.fileChanges || []) {
            if (!fc?.filePath) continue;
            const k = fc.filePath.replace(/\\/g, '/').toLowerCase();
            if (fc.status === 'accepted' || fc.status === 'rejected') {
                settledKeys.add(k);
                continue;
            }
            if (settledKeys.has(k) || seenPatchKeys.has(k)) continue;
            if (typeof fc.newContent !== 'string' || !fc.newContent) continue;
            seenPatchKeys.add(k);
            patches.push({
                filePath: fc.filePath,
                originalContent: fc.originalContent || '',
                patchedContent: fc.newContent,
                unifiedDiff: fc.diff || '',
                changedLineNumbers: fc.changedLines || [],
                isNewFile: !!fc.isNew,
                addedLines: fc.added,
                removedLines: fc.removed,
            });
        }
    }

    // 3. Apply pending patch content to any empty/missing virtual scratch files so unsaved code survives restarts
    const changedSet = new Set<string>();
    const changedLinesMap: Record<string, number[]> = {};

    for (const p of patches) {
        const isVirtual =
            p.filePath.startsWith('unsaved/') ||
            p.filePath.startsWith('untitled') ||
            p.filePath.startsWith('scratch:') ||
            !projectRoot;
        const lines =
            p.changedLineNumbers && p.changedLineNumbers.length > 0
                ? p.changedLineNumbers
                : (p.patchedContent || '').split('\n').map((_, i) => i + 1);

        changedSet.add(p.filePath);
        changedLinesMap[p.filePath] = lines;

        if (isVirtual || p.isNewFile || !files.some((f) => isSamePath(f.path, p.filePath))) {
            const idx = files.findIndex((f) => isSamePath(f.path, p.filePath));
            if (idx >= 0) {
                if (!files[idx].content && p.patchedContent) {
                    files[idx] = { ...files[idx], content: p.patchedContent, modified: true };
                }
            } else if (p.patchedContent) {
                const fname = p.filePath.split(/[\\/]/).pop() || p.filePath;
                files.push({
                    path: p.filePath,
                    name: fname,
                    content: p.patchedContent,
                    language: getLanguageForFile(fname),
                    modified: true,
                });
            }
        }
    }

    return { files, patches, changedSet, changedLinesMap };
}

export function normalizePathKey(p?: string | null): string {
    if (!p) return '';
    return p.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
}

export function loadProjectChatSessions(
    pageId: string,
    projectPath?: string | null,
    projectName?: string | null
): { sessions: AgentChatSession[]; activeSessionId: string } {
    let effectivePath = projectPath;
    let effectiveName = projectName;

    try {
        const savedPages = safeGet('neural_code_project_pages');
        if (savedPages) {
            const parsedPages: CodeProjectPage[] = JSON.parse(savedPages);
            const found = parsedPages?.find(p => p.id === pageId);
            if (found) {
                if (!effectivePath && found.path) effectivePath = found.path;
                if (!effectiveName && found.name) effectiveName = found.name;
            }
        }
    } catch {}

    const candidateKeys: string[] = [];
    if (effectivePath && effectivePath.trim()) {
        const norm = normalizePathKey(effectivePath);
        candidateKeys.push(`neural_code_chats_path_${norm}`);
    }
    if (pageId && pageId.trim()) {
        candidateKeys.push(`neural_code_chat_sessions_${pageId}`);
    }
    if (effectiveName && effectiveName.trim()) {
        const safeName = encodeURIComponent(effectiveName.trim().toLowerCase());
        candidateKeys.push(`neural_code_chats_name_${safeName}`);
    }

    const sanitizeSessions = (list: AgentChatSession[]): AgentChatSession[] =>
        list.map((s) => ({
            ...s,
            timeline: (s.timeline || []).map((t) =>
                t.isWorking ? { ...t, isWorking: false, currentActivity: undefined } : t
            ),
        }));

    for (const key of candidateKeys) {
        try {
            const saved = safeGet(key);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed?.sessions) && parsed.sessions.length > 0) {
                    const activeId = parsed.activeSessionId && parsed.sessions.some((s: AgentChatSession) => s.id === parsed.activeSessionId)
                        ? parsed.activeSessionId
                        : parsed.sessions[0].id;
                    return { sessions: sanitizeSessions(parsed.sessions), activeSessionId: activeId };
                }
            }
        } catch {}
    }

    try {
        const savedPages = safeGet('neural_code_project_pages');
        if (savedPages) {
            const parsedPages = JSON.parse(savedPages);
            const foundPage = parsedPages?.find((p: any) =>
                (pageId && p.id === pageId) ||
                (effectivePath && p.path && normalizePathKey(p.path) === normalizePathKey(effectivePath)) ||
                (effectiveName && p.name && p.name.toLowerCase() === effectiveName.toLowerCase())
            );
            if (Array.isArray(foundPage?.chatSessions) && foundPage.chatSessions.length > 0) {
                const activeId = foundPage.activeSessionId || foundPage.chatSessions[0].id;
                return { sessions: sanitizeSessions(foundPage.chatSessions), activeSessionId: activeId };
            }
        }
    } catch {}

    const def = createDefaultSession('Chat 1');
    return { sessions: [def], activeSessionId: def.id };
}

const lastSavedChatPayloadByKey = new Map<string, string>();
let lastDiskSyncedChatSignature = '';

function writeChatKeyIfChanged(key: string, payload: string): void {
    const prev = lastSavedChatPayloadByKey.get(key);
    if (prev === payload && localStorage.getItem(key)) return;
    lastSavedChatPayloadByKey.set(key, payload);
    safeSet(key, payload);
}

export function saveProjectChatSessions(
    pageId: string,
    sessions: AgentChatSession[],
    activeSessionId: string,
    projectPath?: string | null,
    projectName?: string | null
) {
    if (!pageId && !projectPath && !projectName) return;
    try {
        const boundedSessions = (sessions || []).slice(-25).map(s => ({
            ...s,
            timeline: (s.timeline || []).slice(-60).map(t => ({
                ...t,
                content: t.content && t.content.length > 20000
                    ? t.content.slice(0, 20000) + '... [truncated for storage]'
                    : t.content,
                attachedImages: t.attachedImages?.map(img => ({
                    ...img,
                    dataBase64: img.dataBase64.length > 65000 ? '' : img.dataBase64,
                    previewUrl: img.previewUrl.length > 65000 ? '' : img.previewUrl,
                })).filter(img => !!img.previewUrl),
                attachedFiles: t.attachedFiles?.map(cf => ({
                    ...cf,
                    content: cf.content.length > 8000 ? cf.content.slice(0, 8000) : cf.content,
                })),
            }))
        }));

        const canonicalBody = JSON.stringify({
            sessions: boundedSessions,
            activeSessionId,
        });
        const maxUpdatedAt = boundedSessions.reduce((mx, s) => Math.max(mx, s.updatedAt || 0), 0);
        const payload = JSON.stringify({
            sessions: boundedSessions,
            activeSessionId,
            updatedAt: maxUpdatedAt || 0,
        });

        const chatsToMirror: Record<string, unknown> = {};
        const parsedForDisk = hasMeaningfulChatHistory(boundedSessions)
            ? { sessions: boundedSessions, activeSessionId, updatedAt: maxUpdatedAt || 0 }
            : null;

        if (pageId && pageId.trim()) {
            const k = `neural_code_chat_sessions_${pageId}`;
            writeChatKeyIfChanged(k, payload);
            if (parsedForDisk) chatsToMirror[k] = parsedForDisk;
        }
        if (projectPath && projectPath.trim()) {
            const norm = normalizePathKey(projectPath);
            const k = `neural_code_chats_path_${norm}`;
            writeChatKeyIfChanged(k, payload);
            if (parsedForDisk) chatsToMirror[k] = parsedForDisk;
        }
        if (projectName && projectName.trim()) {
            const safeName = encodeURIComponent(projectName.trim().toLowerCase());
            const k = `neural_code_chats_name_${safeName}`;
            writeChatKeyIfChanged(k, payload);
            if (parsedForDisk) chatsToMirror[k] = parsedForDisk;
        }
        if (Object.keys(chatsToMirror).length > 0) {
            const diskSig = `${Object.keys(chatsToMirror).join('|')}::${canonicalBody}`;
            if (diskSig !== lastDiskSyncedChatSignature) {
                lastDiskSyncedChatSignature = diskSig;
                scheduleWorkbenchDiskSync({ chatsByKey: chatsToMirror });
            }
        }
    } catch (e) {
        console.warn('[sessions] Failed to persist chat sessions:', e);
    }
}
