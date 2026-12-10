import * as monaco from 'monaco-editor';
import type { Checkpoint } from './CheckpointUI';
import type { TimelineEntry } from './codeAgentTypes';
import type { PatchEntry } from './editor-core/types';
import type { OpenFile } from './sessionPersistence';
import {
    closeOtherTabs,
    closeTabsToRight,
    reorderTabs,
    resolveSplitAfterClose,
} from './tabManager';
import { isSamePath } from './workspaceTreeHelpers';

export interface UseCheckpointAndTabControllerParams {
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    rootPathRef: React.MutableRefObject<string | null>;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    setSplitEditorFile: React.Dispatch<React.SetStateAction<string | null>>;
    setFocusedEditorPane: React.Dispatch<React.SetStateAction<'primary' | 'split'>>;
    closingTabPrompt: { isOpen: boolean; tab: OpenFile | null };
    setClosingTabPrompt: React.Dispatch<React.SetStateAction<{ isOpen: boolean; tab: OpenFile | null }>>;
    timeline: TimelineEntry[];
    setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
    preEditSnapshotsRef: React.MutableRefObject<Map<string, { content: string; isNew: boolean }>>;
    setPendingPatches: React.Dispatch<React.SetStateAction<PatchEntry[]>>;
    pendingPatchesRef: React.MutableRefObject<PatchEntry[]>;
    setChangedFiles: React.Dispatch<React.SetStateAction<Set<string>>>;
    changedFilesRef: React.MutableRefObject<Set<string>>;
    setAiChangedLinesByFile: React.Dispatch<React.SetStateAction<Record<string, number[]>>>;
    setDiffPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
    closeFileRef: React.MutableRefObject<(filePath: string) => void>;
    saveFileToBackendRef: React.MutableRefObject<(path: string, content: string, filename?: string) => Promise<void>>;
    clearAIDecorationsRef: React.MutableRefObject<() => void>;
    refreshFileTreeRef: React.MutableRefObject<() => Promise<void>>;
    refreshGitStatusRef: React.MutableRefObject<(targetPath?: string) => Promise<void>>;
    onOpenFileRef: React.MutableRefObject<((node: { name: string; path: string; type?: 'file' | 'folder' }) => Promise<void>) | null>;
    onGoToFileRef: React.MutableRefObject<((filePath: string, line: number, column?: number) => Promise<void>) | null>;
}

/**
 * Manages checkpoint/turn file rollbacks, editor tab close/reorder actions,
 * and cross-file search-result jumps.
 */
export function useCheckpointAndTabController({
    editorRef,
    rootPathRef,
    openFiles,
    setOpenFiles,
    openFilesRef,
    setActiveFile,
    setSplitEditorFile,
    setFocusedEditorPane,
    closingTabPrompt,
    setClosingTabPrompt,
    timeline,
    setTimeline,
    preEditSnapshotsRef,
    setPendingPatches,
    pendingPatchesRef,
    setChangedFiles,
    changedFilesRef,
    setAiChangedLinesByFile,
    setDiffPreviewOpen,
    closeFileRef,
    saveFileToBackendRef,
    clearAIDecorationsRef,
    refreshFileTreeRef,
    refreshGitStatusRef,
    onOpenFileRef,
    onGoToFileRef,
}: UseCheckpointAndTabControllerParams) {
    const revertSnapshotsMap = async (
        rollbackMap: Map<string, { path: string; content: string; isNew: boolean }>,
        baseOpenFiles: OpenFile[]
    ): Promise<OpenFile[]> => {
        let updatedOpenFiles = [...baseOpenFiles];
        const curRoot = rootPathRef.current;

        for (const snap of rollbackMap.values()) {
            const fp = snap.path;
            const isVirtual = fp.startsWith('unsaved/') || fp.startsWith('untitled') || fp.startsWith('scratch:');
            updatedOpenFiles = updatedOpenFiles.filter((f) => f.path !== `diff://${fp}?agent=1`);

            if (snap.isNew) {
                updatedOpenFiles = updatedOpenFiles.filter((f) => !isSamePath(f.path, fp));
                if (!isVirtual && curRoot) {
                    try {
                        if (window.electronAPI?.fs?.delete) {
                            await window.electronAPI.fs.delete(fp);
                        } else {
                            await saveFileToBackendRef.current(fp, '');
                        }
                    } catch {}
                }
            } else {
                const alreadyOpen = updatedOpenFiles.some((f) => isSamePath(f.path, fp));
                if (alreadyOpen) {
                    updatedOpenFiles = updatedOpenFiles.map((f) =>
                        isSamePath(f.path, fp) ? { ...f, content: snap.content, modified: false } : f
                    );
                }
                if (!isVirtual && curRoot) {
                    try {
                        await saveFileToBackendRef.current(fp, snap.content);
                    } catch {}
                }
            }

            Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                if (isSamePath(k, fp)) preEditSnapshotsRef.current.delete(k);
            });
        }

        openFilesRef.current = updatedOpenFiles;
        setOpenFiles(updatedOpenFiles);
        setPendingPatches((prev) => {
            const next = prev.filter((p) => !rollbackMap.has(p.filePath.replace(/\\/g, '/').toLowerCase()));
            pendingPatchesRef.current = next;
            return next;
        });
        setChangedFiles((prev) => {
            const next = new Set<string>();
            prev.forEach((p) => {
                if (!rollbackMap.has(p.replace(/\\/g, '/').toLowerCase())) next.add(p);
            });
            changedFilesRef.current = next;
            return next;
        });
        setAiChangedLinesByFile((prev) => {
            const next: Record<string, number[]> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (!rollbackMap.has(k.replace(/\\/g, '/').toLowerCase())) next[k] = v;
            }
            return next;
        });
        clearAIDecorationsRef.current();
        setDiffPreviewOpen(false);
        if (curRoot) void refreshFileTreeRef.current();
        return updatedOpenFiles;
    };

    const handleRestoreCheckpoint = async (checkpoint: Checkpoint) => {
        const rollbackMap = new Map<string, { path: string; content: string; isNew: boolean }>();
        const turnsToRollback = timeline
            .slice(Math.max(0, checkpoint.turnIndex))
            .filter((t) => t.role === 'turn');

        for (let i = turnsToRollback.length - 1; i >= 0; i--) {
            const turn = turnsToRollback[i];
            const snaps =
                turn.preTurnFiles && turn.preTurnFiles.length > 0
                    ? turn.preTurnFiles
                    : (turn.fileChanges || []).map((fc) => ({
                          path: fc.filePath,
                          content: fc.originalContent || '',
                          isNew: !!fc.isNew,
                      }));
            for (const snap of snaps) {
                const key = snap.path.replace(/\\/g, '/').toLowerCase();
                rollbackMap.set(key, {
                    path: snap.path,
                    content: snap.content || '',
                    isNew: !!snap.isNew,
                });
            }
        }

        for (const snap of checkpoint.filesSnapshot) {
            const key = snap.path.replace(/\\/g, '/').toLowerCase();
            if (!rollbackMap.has(key)) {
                rollbackMap.set(key, {
                    path: snap.path,
                    content: snap.content || '',
                    isNew: !!snap.isNew,
                });
            }
        }

        await revertSnapshotsMap(rollbackMap, openFilesRef.current);
        setTimeline((prev) =>
            prev.map((entry, idx) =>
                idx >= checkpoint.turnIndex && entry.role === 'turn' && entry.fileChanges
                    ? { ...entry, fileChanges: entry.fileChanges.map((fc) => ({ ...fc, status: 'rejected' as const })) }
                    : entry
            )
        );
        void refreshGitStatusRef.current();
    };

    const handleRequestCloseTab = (targetPath: string) => {
        const file = openFiles.find((f) => f.path === targetPath);
        if (!file) return;

        if (file.modified) {
            setClosingTabPrompt({ isOpen: true, tab: file });
        } else {
            closeFileRef.current(targetPath);
        }
    };

    const handleConfirmSaveAndClose = async () => {
        if (!closingTabPrompt.tab) return;
        const tabToSave = closingTabPrompt.tab;
        await saveFileToBackendRef.current(tabToSave.path, tabToSave.content, tabToSave.name);
        closeFileRef.current(tabToSave.path);
        setClosingTabPrompt({ isOpen: false, tab: null });
    };

    const handleConfirmDiscardAndClose = () => {
        if (!closingTabPrompt.tab) return;
        closeFileRef.current(closingTabPrompt.tab.path);
        setClosingTabPrompt({ isOpen: false, tab: null });
    };

    const handleCloseOtherTabs = (keepPath: string) => {
        const others = openFiles.filter((f) => f.path !== keepPath);
        const modifiedOthers = others.filter((f) => f.modified);
        if (modifiedOthers.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modifiedOthers.length} file(s)?`)) return;
        }
        const res = closeOtherTabs(openFiles, keepPath);
        setOpenFiles(res.tabs);
        setActiveFile(res.nextActivePath);
        setSplitEditorFile((cur) => resolveSplitAfterClose(res.tabs.map((t) => t.path), cur, res.nextActivePath));
    };

    const handleCloseTabsToRight = (targetPath: string) => {
        const idx = openFiles.findIndex((f) => f.path === targetPath);
        if (idx === -1) return;
        const toRight = openFiles.slice(idx + 1);
        const modifiedToRight = toRight.filter((f) => f.modified);
        if (modifiedToRight.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modifiedToRight.length} file(s)?`)) return;
        }
        const res = closeTabsToRight(openFiles, targetPath);
        setOpenFiles(res.tabs);
        setActiveFile(res.nextActivePath);
        setSplitEditorFile((cur) => resolveSplitAfterClose(res.tabs.map((t) => t.path), cur, res.nextActivePath));
    };

    const handleCloseAllTabs = () => {
        const modified = openFiles.filter((f) => f.modified);
        if (modified.length > 0) {
            if (!window.confirm(`Discard unsaved changes in ${modified.length} file(s)?`)) return;
        }
        setOpenFiles([]);
        setActiveFile(null);
        setSplitEditorFile(null);
        setFocusedEditorPane('primary');
    };

    const handleReorderTabs = (fromIdx: number, toIdx: number) => {
        setOpenFiles((prev) => reorderTabs(prev, fromIdx, toIdx));
    };

    const handleOpenSearchMatch = async (filePath: string, line: number, column?: number) => {
        const target = openFilesRef.current.find((f) => isSamePath(f.path, filePath));
        if (!target) {
            await onOpenFileRef.current?.({
                name: filePath.split(/[\\/]/).pop() || '',
                path: filePath,
                type: 'file',
            });
        } else {
            setActiveFile(target.path);
        }

        setTimeout(() => {
            if (editorRef.current) {
                editorRef.current.revealLineInCenter(line);
                editorRef.current.setPosition({ lineNumber: line, column: column || 1 });
                editorRef.current.focus();
            }
        }, 60);
    };
    onGoToFileRef.current = handleOpenSearchMatch;

    return {
        revertSnapshotsMap,
        handleRestoreCheckpoint,
        handleRequestCloseTab,
        handleConfirmSaveAndClose,
        handleConfirmDiscardAndClose,
        handleCloseOtherTabs,
        handleCloseTabsToRight,
        handleCloseAllTabs,
        handleReorderTabs,
        handleOpenSearchMatch,
    };
}
