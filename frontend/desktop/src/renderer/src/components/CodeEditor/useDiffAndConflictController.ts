import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import type { ThemeMode } from '../../theme/tokens';
import type { TimelineEntry } from './codeAgentTypes';
import type { PatchEntry } from './editor-core/types';
import {
    applyHunkAcceptance,
    applyHunkRejection,
    computeChangedLinesFromHunks,
    computeDiffHunks,
    type DiffHunk,
} from './editor-core/hunkDiff';
import {
    parseMergeConflicts,
    resolveAllMergeConflicts,
    resolveMergeConflictBlock,
    type MergeConflictBlock,
    type MergeConflictResolution,
} from './editor-core/mergeConflict';
import type { OpenFile } from './sessionPersistence';
import { isSamePath } from './workspaceTreeHelpers';

export interface DiffAndConflictControllerParams {
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    decorationsRef: React.MutableRefObject<string[]>;
    syncHunkPositionsRef: React.MutableRefObject<() => void>;
    syncConflictPositionsRef: React.MutableRefObject<() => void>;
    preEditSnapshotsRef: React.MutableRefObject<Map<string, { content: string; isNew: boolean }>>;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    pendingPatches: PatchEntry[];
    setPendingPatches: React.Dispatch<React.SetStateAction<PatchEntry[]>>;
    pendingPatchesRef: React.MutableRefObject<PatchEntry[]>;
    setChangedFiles: React.Dispatch<React.SetStateAction<Set<string>>>;
    changedFilesRef: React.MutableRefObject<Set<string>>;
    setAiChangedLinesByFile: React.Dispatch<React.SetStateAction<Record<string, number[]>>>;
    setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
    setDiffPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
    rootPath: string | null;
    activeFile: string | null;
    activeFileRef: React.MutableRefObject<string | null>;
    effectiveActiveFile: string | null;
    activeFileObj: OpenFile | undefined;
    askBeforeEditing: boolean;
    fontSize: number;
    themeMode: ThemeMode;
    editorMountedSeq: number;
    saveFileToBackend: (path: string, content: string, filename?: string) => Promise<any>;
    clearAIDecorations: () => void;
    refreshFileTree: () => Promise<void> | void;
    updateFileContent: (path: string, content: string) => void;
}

export function useDiffAndConflictController({
    editorRef,
    decorationsRef,
    syncHunkPositionsRef,
    syncConflictPositionsRef,
    preEditSnapshotsRef,
    openFiles,
    setOpenFiles,
    openFilesRef,
    pendingPatches,
    setPendingPatches,
    pendingPatchesRef,
    setChangedFiles,
    changedFilesRef,
    setAiChangedLinesByFile,
    setTimeline,
    setDiffPreviewOpen,
    rootPath,
    activeFile,
    activeFileRef,
    effectiveActiveFile,
    activeFileObj,
    askBeforeEditing,
    fontSize,
    themeMode,
    editorMountedSeq,
    saveFileToBackend,
    clearAIDecorations,
    refreshFileTree,
    updateFileContent,
}: DiffAndConflictControllerParams) {
    const hunkViewZoneIdsRef = useRef<string[]>([]);
    const hunkZoneNodesRef = useRef<Map<string, HTMLElement>>(new Map());
    const [hunkWidgetPositions, setHunkWidgetPositions] = useState<
        Array<{ hunk: DiffHunk; top: number; left: number; editorHeight: number }>
    >([]);
    const conflictViewZoneIdsRef = useRef<string[]>([]);
    const conflictZoneNodesRef = useRef<Map<string, HTMLElement>>(new Map());
    const conflictDecorationsRef = useRef<string[]>([]);
    const [conflictWidgetPositions, setConflictWidgetPositions] = useState<
        Array<{ block: MergeConflictBlock; top: number; left: number; editorHeight: number }>
    >([]);
    const [activeConflictIndex, setActiveConflictIndex] = useState<number>(0);

    const markTimelineFilesStatus = useCallback(
        (nextStatus: 'accepted' | 'rejected', singlePath?: string) => {
            setTimeline((prev) =>
                prev.map((item) => {
                    if (item.role !== 'turn' || !item.fileChanges || item.fileChanges.length === 0) return item;
                    let touched = false;
                    const updatedChanges = item.fileChanges.map((fc) => {
                        if (fc.status !== 'pending') return fc;
                        if (!singlePath || isSamePath(fc.filePath, singlePath)) {
                            touched = true;
                            return { ...fc, status: nextStatus };
                        }
                        return fc;
                    });
                    return touched ? { ...item, fileChanges: updatedChanges } : item;
                })
            );
        },
        [setTimeline]
    );

    const handleKeepChanges = useCallback(async () => {
        for (const p of pendingPatches) {
            const isVirtual = p.filePath.startsWith('unsaved/') || p.filePath.startsWith('untitled') || p.filePath.startsWith('scratch:');
            if (!isVirtual && rootPath) {
                await saveFileToBackend(p.filePath, p.patchedContent);
            }
        }
        markTimelineFilesStatus('accepted');
        setOpenFiles((prev) => {
            const next = prev
                .filter((f) => !(f.isDiff && f.path.includes('?agent=1')))
                .map((f) => {
                    const isVirtual = f.path.startsWith('unsaved/') || f.path.startsWith('untitled') || f.path.startsWith('scratch:');
                    return !isVirtual && pendingPatches.some((p) => isSamePath(p.filePath, f.path))
                        ? { ...f, modified: false }
                        : f;
                });
            openFilesRef.current = next;
            return next;
        });
        pendingPatchesRef.current = [];
        changedFilesRef.current = new Set();
        setPendingPatches([]);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        clearAIDecorations();
        preEditSnapshotsRef.current.clear();
        setDiffPreviewOpen(false);
        if (rootPath) void refreshFileTree();
    }, [
        pendingPatches,
        rootPath,
        saveFileToBackend,
        markTimelineFilesStatus,
        setOpenFiles,
        openFilesRef,
        pendingPatchesRef,
        changedFilesRef,
        setPendingPatches,
        setChangedFiles,
        setAiChangedLinesByFile,
        clearAIDecorations,
        preEditSnapshotsRef,
        setDiffPreviewOpen,
        refreshFileTree,
    ]);

    const handleUndoChanges = useCallback(async () => {
        const patchesToRevert = [...pendingPatches];
        for (const p of patchesToRevert) {
            const fp = p.filePath;
            const snap = preEditSnapshotsRef.current.get(fp);
            const isNew = snap ? snap.isNew : !!p.isNewFile;
            const orig = snap ? snap.content : p.originalContent;
            const isVirtual = fp.startsWith('unsaved/') || fp.startsWith('untitled') || fp.startsWith('scratch:');

            if (isNew) {
                setOpenFiles((prev) => {
                    const next = prev.filter((f) => !isSamePath(f.path, fp) && f.path !== `diff://${fp}?agent=1`);
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    try {
                        if (window.electronAPI?.fs?.delete) {
                            await window.electronAPI.fs.delete(fp);
                        } else {
                            await saveFileToBackend(fp, '');
                        }
                    } catch {
                        try {
                            await saveFileToBackend(fp, '');
                        } catch {}
                    }
                }
            } else {
                setOpenFiles((prev) => {
                    const next = prev
                        .filter((f) => f.path !== `diff://${fp}?agent=1`)
                        .map((f) => (isSamePath(f.path, fp) ? { ...f, content: orig, modified: false } : f));
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    await saveFileToBackend(fp, orig);
                }
            }
        }
        markTimelineFilesStatus('rejected');
        pendingPatchesRef.current = [];
        changedFilesRef.current = new Set();
        setPendingPatches([]);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        clearAIDecorations();
        preEditSnapshotsRef.current.clear();
        setDiffPreviewOpen(false);
        if (rootPath) void refreshFileTree();
    }, [
        pendingPatches,
        preEditSnapshotsRef,
        setOpenFiles,
        openFilesRef,
        rootPath,
        saveFileToBackend,
        markTimelineFilesStatus,
        pendingPatchesRef,
        changedFilesRef,
        setPendingPatches,
        setChangedFiles,
        setAiChangedLinesByFile,
        clearAIDecorations,
        setDiffPreviewOpen,
        refreshFileTree,
    ]);

    const handleAcceptSingleFile = useCallback(
        async (filePath: string) => {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (!patch) return;
            const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');
            if (!isVirtual && rootPath) {
                await saveFileToBackend(patch.filePath, patch.patchedContent);
            }
            markTimelineFilesStatus('accepted', filePath);
            setOpenFiles((prev) => {
                const next = prev
                    .filter((f) => f.path !== `diff://${patch.filePath}?agent=1`)
                    .map((f) => (!isVirtual && isSamePath(f.path, filePath) ? { ...f, modified: false } : f));
                openFilesRef.current = next;
                return next;
            });
            setPendingPatches((prev) => {
                const next = prev.filter((p) => !isSamePath(p.filePath, filePath));
                pendingPatchesRef.current = next;
                return next;
            });
            setChangedFiles((prev) => {
                const next = new Set<string>();
                prev.forEach((p) => {
                    if (!isSamePath(p, filePath)) next.add(p);
                });
                changedFilesRef.current = next;
                return next;
            });
            setAiChangedLinesByFile((prev) => {
                const next: Record<string, number[]> = {};
                for (const [k, v] of Object.entries(prev)) {
                    if (!isSamePath(k, filePath)) next[k] = v;
                }
                return next;
            });
            Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
            });
            if (activeFile && isSamePath(activeFile, filePath)) clearAIDecorations();
            if (rootPath) void refreshFileTree();
        },
        [
            pendingPatches,
            rootPath,
            saveFileToBackend,
            markTimelineFilesStatus,
            setOpenFiles,
            openFilesRef,
            setPendingPatches,
            pendingPatchesRef,
            setChangedFiles,
            changedFilesRef,
            setAiChangedLinesByFile,
            preEditSnapshotsRef,
            activeFile,
            clearAIDecorations,
            refreshFileTree,
        ]
    );

    const handleRejectSingleFile = useCallback(
        async (filePath: string) => {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (!patch) return;
            const snap = preEditSnapshotsRef.current.get(patch.filePath) ?? preEditSnapshotsRef.current.get(filePath);
            const isNew = snap ? snap.isNew : !!patch.isNewFile;
            const orig = snap ? snap.content : patch.originalContent;
            const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');

            if (isNew) {
                setOpenFiles((prev) => {
                    const next = prev.filter((f) => !isSamePath(f.path, filePath) && f.path !== `diff://${patch.filePath}?agent=1`);
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    try {
                        if (window.electronAPI?.fs?.delete) {
                            await window.electronAPI.fs.delete(patch.filePath);
                        } else {
                            await saveFileToBackend(patch.filePath, '');
                        }
                    } catch {}
                }
            } else {
                setOpenFiles((prev) => {
                    const next = prev
                        .filter((f) => f.path !== `diff://${patch.filePath}?agent=1`)
                        .map((f) => (isSamePath(f.path, filePath) ? { ...f, content: orig, modified: false } : f));
                    openFilesRef.current = next;
                    return next;
                });
                if (!isVirtual && rootPath) {
                    await saveFileToBackend(patch.filePath, orig);
                }
            }
            markTimelineFilesStatus('rejected', filePath);
            setPendingPatches((prev) => {
                const next = prev.filter((p) => !isSamePath(p.filePath, filePath));
                pendingPatchesRef.current = next;
                return next;
            });
            setChangedFiles((prev) => {
                const next = new Set<string>();
                prev.forEach((p) => {
                    if (!isSamePath(p, filePath)) next.add(p);
                });
                changedFilesRef.current = next;
                return next;
            });
            setAiChangedLinesByFile((prev) => {
                const next: Record<string, number[]> = {};
                for (const [k, v] of Object.entries(prev)) {
                    if (!isSamePath(k, filePath)) next[k] = v;
                }
                return next;
            });
            Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
            });
            if (activeFile && isSamePath(activeFile, filePath)) clearAIDecorations();
            if (rootPath) void refreshFileTree();
        },
        [
            pendingPatches,
            preEditSnapshotsRef,
            setOpenFiles,
            openFilesRef,
            rootPath,
            saveFileToBackend,
            markTimelineFilesStatus,
            setPendingPatches,
            pendingPatchesRef,
            setChangedFiles,
            changedFilesRef,
            setAiChangedLinesByFile,
            activeFile,
            clearAIDecorations,
            refreshFileTree,
        ]
    );

    const activePendingPatch = useMemo(() => {
        if (!effectiveActiveFile || activeFileObj?.isDiff || activeFileObj?.isBinary) return undefined;
        return pendingPatches.find((p) => isSamePath(p.filePath, effectiveActiveFile));
    }, [pendingPatches, effectiveActiveFile, activeFileObj]);

    const activeHunks = useMemo(() => {
        if (!activePendingPatch) return [];
        const currentText = activeFileObj ? activeFileObj.content : activePendingPatch.patchedContent;
        return computeDiffHunks(activePendingPatch.originalContent || '', currentText || '');
    }, [activePendingPatch, activeFileObj]);

    const handleAcceptHunk = useCallback(
        async (filePath: string, hunk: DiffHunk) => {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (!patch) return;
            const curr = openFiles.find((f) => isSamePath(f.path, filePath))?.content ?? patch.patchedContent;
            const nextOriginal = applyHunkAcceptance(patch.originalContent || '', curr, hunk);
            const remaining = computeDiffHunks(nextOriginal, curr);
            if (remaining.length === 0) {
                await handleAcceptSingleFile(filePath);
                return;
            }
            const remLines = computeChangedLinesFromHunks(remaining);
            setPendingPatches((prev) =>
                prev.map((p) =>
                    isSamePath(p.filePath, filePath)
                        ? { ...p, originalContent: nextOriginal, patchedContent: curr, changedLineNumbers: remLines }
                        : p
                )
            );
            setAiChangedLinesByFile((prev) => ({ ...prev, [filePath]: remLines }));
        },
        [pendingPatches, openFiles, handleAcceptSingleFile, setPendingPatches, setAiChangedLinesByFile]
    );

    const handleRejectHunk = useCallback(
        async (filePath: string, hunk: DiffHunk) => {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (!patch) return;
            const curr = openFiles.find((f) => isSamePath(f.path, filePath))?.content ?? patch.patchedContent;
            const reverted = applyHunkRejection(patch.originalContent || '', curr, hunk);
            const isVirtual = filePath.startsWith('unsaved/') || filePath.startsWith('untitled') || filePath.startsWith('scratch:');
            const remaining = computeDiffHunks(patch.originalContent || '', reverted);

            setOpenFiles((prev) =>
                prev.map((f) => (isSamePath(f.path, filePath) ? { ...f, content: reverted, modified: remaining.length > 0 || isVirtual } : f))
            );
            if (!isVirtual && rootPath && (!askBeforeEditing || remaining.length === 0)) {
                await saveFileToBackend(patch.filePath, reverted);
            }

            if (remaining.length === 0) {
                if (patch.isNewFile && reverted === '') {
                    await handleRejectSingleFile(filePath);
                    return;
                }
                markTimelineFilesStatus('rejected', filePath);
                setPendingPatches((prev) => prev.filter((p) => !isSamePath(p.filePath, filePath)));
                setChangedFiles((prev) => {
                    const next = new Set<string>();
                    prev.forEach((p) => {
                        if (!isSamePath(p, filePath)) next.add(p);
                    });
                    return next;
                });
                setAiChangedLinesByFile((prev) => {
                    const next: Record<string, number[]> = {};
                    for (const [k, v] of Object.entries(prev)) {
                        if (!isSamePath(k, filePath)) next[k] = v;
                    }
                    return next;
                });
                Array.from(preEditSnapshotsRef.current.keys()).forEach((k) => {
                    if (isSamePath(k, filePath)) preEditSnapshotsRef.current.delete(k);
                });
                clearAIDecorations();
                return;
            }

            const remLines = computeChangedLinesFromHunks(remaining);
            setPendingPatches((prev) =>
                prev.map((p) =>
                    isSamePath(p.filePath, filePath)
                        ? { ...p, patchedContent: reverted, changedLineNumbers: remLines }
                        : p
                )
            );
            setAiChangedLinesByFile((prev) => ({ ...prev, [filePath]: remLines }));
        },
        [
            pendingPatches,
            openFiles,
            setOpenFiles,
            rootPath,
            askBeforeEditing,
            saveFileToBackend,
            handleRejectSingleFile,
            markTimelineFilesStatus,
            setPendingPatches,
            setChangedFiles,
            setAiChangedLinesByFile,
            preEditSnapshotsRef,
            clearAIDecorations,
        ]
    );

    useEffect(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model || !effectiveActiveFile || !activePendingPatch || activeHunks.length === 0) {
            if (editor && hunkViewZoneIdsRef.current.length > 0) {
                try {
                    editor.changeViewZones((accessor) => {
                        hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                        hunkViewZoneIdsRef.current = [];
                    });
                } catch {}
            }
            hunkZoneNodesRef.current.clear();
            setHunkWidgetPositions([]);
            return;
        }

        const changedLineNums = computeChangedLinesFromHunks(activeHunks);
        const decorations: monaco.editor.IModelDeltaDecoration[] = changedLineNums.map((line) => ({
            range: new monaco.Range(line, 1, line, 1),
            options: {
                isWholeLine: true,
                className: 'ai-line-added',
            },
        }));
        decorationsRef.current = editor.deltaDecorations(decorationsRef.current, decorations);

        const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight) || 24;
        const modelLineCount = model.getLineCount();
        const zoneNodes = new Map<string, HTMLElement>();

        const syncOverlayPositions = () => {
            const ed = editorRef.current;
            const edDom = ed?.getDomNode();
            if (!ed || !edDom) return;
            const edRect = edDom.getBoundingClientRect();
            const layout = ed.getLayoutInfo();
            const next: Array<{ hunk: DiffHunk; top: number; left: number; editorHeight: number }> = [];
            for (const h of activeHunks) {
                const node = zoneNodes.get(h.id);
                if (!node || !node.isConnected) continue;
                const zRect = node.getBoundingClientRect();
                if (zRect.height === 0) continue;
                next.push({
                    hunk: h,
                    top: Math.round(zRect.top - edRect.top),
                    left: layout.contentLeft + 8,
                    editorHeight: layout.height,
                });
            }
            setHunkWidgetPositions(next);
        };
        syncHunkPositionsRef.current = syncOverlayPositions;

        editor.changeViewZones((accessor) => {
            hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
            const newIds: string[] = [];

            for (const h of activeHunks) {
                const dom = document.createElement('div');
                dom.style.width = '100%';
                dom.style.boxSizing = 'border-box';
                dom.style.pointerEvents = 'none';
                dom.style.fontFamily = "'Geist Mono', monospace";
                dom.style.fontSize = `${fontSize}px`;
                dom.style.lineHeight = `${lineHeight}px`;

                const slot = document.createElement('div');
                slot.style.height = '26px';
                dom.appendChild(slot);

                if (h.removedLines.length > 0) {
                    const delBox = document.createElement('div');
                    delBox.style.background = themeMode === 'dark' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(239, 68, 68, 0.09)';
                    delBox.style.borderLeft = '3px solid rgba(239, 68, 68, 0.8)';
                    delBox.style.color = themeMode === 'dark' ? '#fca5a5' : '#991b1b';
                    for (const rawLine of h.removedLines) {
                        const row = document.createElement('div');
                        row.style.height = `${lineHeight}px`;
                        row.style.lineHeight = `${lineHeight}px`;
                        row.style.whiteSpace = 'pre';
                        row.style.overflow = 'hidden';
                        row.style.paddingLeft = '6px';
                        row.style.opacity = '0.88';
                        row.textContent = rawLine;
                        delBox.appendChild(row);
                    }
                    dom.appendChild(delBox);
                }

                const totalHeight = 26 + h.removedLines.length * lineHeight;
                const afterLine =
                    h.type === 'delete'
                        ? Math.max(0, Math.min(modelLineCount, h.newStartLine - 1))
                        : Math.max(0, h.newStartLine - 1);

                zoneNodes.set(h.id, dom);
                const zid = accessor.addZone({
                    afterLineNumber: afterLine,
                    heightInPx: totalHeight,
                    domNode: dom,
                    onDomNodeTop: () => {
                        requestAnimationFrame(syncOverlayPositions);
                    },
                });
                newIds.push(zid);
            }

            hunkViewZoneIdsRef.current = newIds;
        });

        hunkZoneNodesRef.current = zoneNodes;
        const raf = requestAnimationFrame(syncOverlayPositions);
        const timer = setTimeout(syncOverlayPositions, 45);

        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(timer);
            syncHunkPositionsRef.current = () => {};
            const ed = editorRef.current;
            if (ed && hunkViewZoneIdsRef.current.length > 0) {
                try {
                    ed.changeViewZones((accessor) => {
                        hunkViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                        hunkViewZoneIdsRef.current = [];
                    });
                } catch {}
            }
        };
    }, [
        activeHunks,
        effectiveActiveFile,
        activePendingPatch,
        fontSize,
        themeMode,
        editorMountedSeq,
        editorRef,
        decorationsRef,
        syncHunkPositionsRef,
    ]);

    const activeMergeConflicts = useMemo(() => {
        if (!effectiveActiveFile || activeFileObj?.isDiff || activeFileObj?.isBinary) return [];
        return parseMergeConflicts(activeFileObj?.content || '');
    }, [effectiveActiveFile, activeFileObj]);

    const handleResolveConflict = useCallback(
        (filePath: string, blockId: string, resolution: MergeConflictResolution) => {
            const target = openFilesRef.current.find((f) => isSamePath(f.path, filePath));
            if (!target) return;
            const nextContent = resolveMergeConflictBlock(target.content || '', blockId, resolution);
            if (nextContent !== target.content) {
                updateFileContent(target.path, nextContent);
                const cur = editorRef.current?.getModel();
                if (cur && activeFileRef.current && isSamePath(activeFileRef.current, target.path) && cur.getValue() !== nextContent) {
                    cur.setValue(nextContent);
                }
            }
        },
        [openFilesRef, updateFileContent, editorRef, activeFileRef]
    );

    const handleResolveAllConflicts = useCallback(
        (filePath: string, resolution: 'current' | 'incoming' | 'both') => {
            const target = openFilesRef.current.find((f) => isSamePath(f.path, filePath));
            if (!target) return;
            const nextContent = resolveAllMergeConflicts(target.content || '', resolution);
            if (nextContent !== target.content) {
                updateFileContent(target.path, nextContent);
                const cur = editorRef.current?.getModel();
                if (cur && activeFileRef.current && isSamePath(activeFileRef.current, target.path) && cur.getValue() !== nextContent) {
                    cur.setValue(nextContent);
                }
            }
        },
        [openFilesRef, updateFileContent, editorRef, activeFileRef]
    );

    const handleJumpConflict = useCallback(
        (idx: number) => {
            if (activeMergeConflicts.length === 0) return;
            const wrapped = ((idx % activeMergeConflicts.length) + activeMergeConflicts.length) % activeMergeConflicts.length;
            setActiveConflictIndex(wrapped);
            const block = activeMergeConflicts[wrapped];
            if (editorRef.current && block) {
                editorRef.current.revealLineInCenter(block.startLine);
                editorRef.current.setPosition({ lineNumber: block.startLine, column: 1 });
            }
        },
        [activeMergeConflicts, editorRef]
    );

    useEffect(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model || activeMergeConflicts.length === 0) {
            if (editor) {
                conflictDecorationsRef.current = editor.deltaDecorations(conflictDecorationsRef.current, []);
                if (conflictViewZoneIdsRef.current.length > 0) {
                    try {
                        editor.changeViewZones((accessor) => {
                            conflictViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                            conflictViewZoneIdsRef.current = [];
                        });
                    } catch {}
                }
            }
            conflictZoneNodesRef.current.clear();
            setConflictWidgetPositions([]);
            return;
        }

        const decorations: monaco.editor.IModelDeltaDecoration[] = [];
        for (const block of activeMergeConflicts) {
            decorations.push({
                range: new monaco.Range(block.startLine, 1, block.startLine, 1),
                options: { isWholeLine: true, className: 'neural-conflict-marker' },
            });
            const currentEndLine = (block.baseSeparatorLine ?? block.separatorLine) - 1;
            if (currentEndLine >= block.startLine + 1) {
                decorations.push({
                    range: new monaco.Range(block.startLine + 1, 1, currentEndLine, 1),
                    options: { isWholeLine: true, className: 'neural-conflict-current' },
                });
            }
            if (block.baseSeparatorLine !== undefined) {
                decorations.push({
                    range: new monaco.Range(block.baseSeparatorLine, 1, block.baseSeparatorLine, 1),
                    options: { isWholeLine: true, className: 'neural-conflict-marker' },
                });
                if (block.separatorLine - 1 >= block.baseSeparatorLine + 1) {
                    decorations.push({
                        range: new monaco.Range(block.baseSeparatorLine + 1, 1, block.separatorLine - 1, 1),
                        options: { isWholeLine: true, className: 'neural-conflict-base' },
                    });
                }
            }
            decorations.push({
                range: new monaco.Range(block.separatorLine, 1, block.separatorLine, 1),
                options: { isWholeLine: true, className: 'neural-conflict-marker' },
            });
            if (block.endLine - 1 >= block.separatorLine + 1) {
                decorations.push({
                    range: new monaco.Range(block.separatorLine + 1, 1, block.endLine - 1, 1),
                    options: { isWholeLine: true, className: 'neural-conflict-incoming' },
                });
            }
            decorations.push({
                range: new monaco.Range(block.endLine, 1, block.endLine, 1),
                options: { isWholeLine: true, className: 'neural-conflict-marker' },
            });
        }
        conflictDecorationsRef.current = editor.deltaDecorations(conflictDecorationsRef.current, decorations);

        const zoneNodes = new Map<string, HTMLElement>();
        const syncOverlayPositions = () => {
            const ed = editorRef.current;
            const edDom = ed?.getDomNode();
            if (!ed || !edDom) return;
            const edRect = edDom.getBoundingClientRect();
            const layout = ed.getLayoutInfo();
            const next: Array<{ block: MergeConflictBlock; top: number; left: number; editorHeight: number }> = [];
            for (const block of activeMergeConflicts) {
                const node = zoneNodes.get(block.id);
                if (!node || !node.isConnected) continue;
                const zRect = node.getBoundingClientRect();
                if (zRect.height === 0) continue;
                next.push({
                    block,
                    top: Math.round(zRect.top - edRect.top),
                    left: layout.contentLeft + 8,
                    editorHeight: layout.height,
                });
            }
            setConflictWidgetPositions(next);
        };
        syncConflictPositionsRef.current = syncOverlayPositions;

        editor.changeViewZones((accessor) => {
            conflictViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
            const newIds: string[] = [];
            for (const block of activeMergeConflicts) {
                const dom = document.createElement('div');
                dom.style.width = '100%';
                dom.style.height = '26px';
                dom.style.pointerEvents = 'none';
                zoneNodes.set(block.id, dom);
                const zid = accessor.addZone({
                    afterLineNumber: Math.max(0, block.startLine - 1),
                    heightInPx: 26,
                    domNode: dom,
                    onDomNodeTop: () => {
                        requestAnimationFrame(syncOverlayPositions);
                    },
                });
                newIds.push(zid);
            }
            conflictViewZoneIdsRef.current = newIds;
        });

        conflictZoneNodesRef.current = zoneNodes;
        const raf = requestAnimationFrame(syncOverlayPositions);
        const timer = setTimeout(syncOverlayPositions, 45);

        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(timer);
            syncConflictPositionsRef.current = () => {};
            const ed = editorRef.current;
            if (ed && conflictViewZoneIdsRef.current.length > 0) {
                try {
                    ed.changeViewZones((accessor) => {
                        conflictViewZoneIdsRef.current.forEach((id) => accessor.removeZone(id));
                        conflictViewZoneIdsRef.current = [];
                    });
                } catch {}
            }
        };
    }, [activeMergeConflicts, effectiveActiveFile, themeMode, editorMountedSeq, editorRef, syncConflictPositionsRef]);

    return {
        hunkWidgetPositions,
        conflictWidgetPositions,
        activeConflictIndex,
        activePendingPatch,
        activeHunks,
        activeMergeConflicts,
        markTimelineFilesStatus,
        handleKeepChanges,
        handleUndoChanges,
        handleAcceptSingleFile,
        handleRejectSingleFile,
        handleAcceptHunk,
        handleRejectHunk,
        handleResolveConflict,
        handleResolveAllConflicts,
        handleJumpConflict,
    };
}
