import { useCallback } from 'react';
import type React from 'react';
import * as monaco from 'monaco-editor';
import { backendUrl } from '../../lib/backendUrl';
import { getLanguageForFile } from '../../lib/languageMap';
import { safeSet } from '../../lib/safeStorage';
import type { ThemeMode } from '../../theme/tokens';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import { registerInlineCompletionProvider } from './InlineCompletionProvider';
import { registerLanguageCompletions } from './languages/registerLanguageCompletions';
import { lspDidChange, lspDidClose, registerLspBridge } from './languages/registerLspBridge';
import type { OpenFile } from './sessionPersistence';
import {
    closeEditorGroup,
    closeTabInGroup,
    collectGridGroups,
    createInitialEditorGrid,
    formatTextDeterministic,
    moveTabBetweenGroups,
    resolveSplitAfterClose,
    setGroupActiveFile,
    setSplitGroupSizes,
    splitEditorGroup,
    type EditorGroupNode,
    type SplitDirection,
} from './tabManager';
import { isSamePath, resolveRootForFile } from './workspaceTreeHelpers';

const getLanguage = getLanguageForFile;

export interface UseEditorTabsAndSplitControllerParams {
    rootPath: string | null;
    rootPathRef: React.MutableRefObject<string | null>;
    workspaceRootsRef: React.MutableRefObject<string[]>;
    rootHandleRef: React.MutableRefObject<FileSystemDirectoryHandle | null>;
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    splitEditorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    monacoApiRef: React.MutableRefObject<typeof monaco>;
    inlineProviderDisposableRef: React.MutableRefObject<monaco.IDisposable | null>;
    markerDisposableRef: React.MutableRefObject<monaco.IDisposable | null>;
    syncHunkPositionsRef: React.MutableRefObject<() => void>;
    syncConflictPositionsRef: React.MutableRefObject<() => void>;
    syncMonacoMarkersRef: React.MutableRefObject<(m: typeof monaco) => void>;
    onGoToFileRef: React.MutableRefObject<((filePath: string, line: number, column?: number) => Promise<void>) | null>;
    handleInlineEditOpenRef: React.MutableRefObject<(() => void) | null>;
    handleSelectionCodeActionRef: React.MutableRefObject<((mode: 'add' | 'explain' | 'fix') => void) | null>;
    handleRequestCloseTabRef: React.MutableRefObject<(filePath: string) => void>;
    handleToggleBreakpointRef: React.MutableRefObject<(filePath: string, line: number) => void>;
    selectedLlmModelRef: React.MutableRefObject<string>;
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    activeFile: string | null;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    activeFileRef: React.MutableRefObject<string | null>;
    splitEditorFile: string | null;
    setSplitEditorFile: React.Dispatch<React.SetStateAction<string | null>>;
    focusedEditorPane: 'primary' | 'split';
    setFocusedEditorPane: React.Dispatch<React.SetStateAction<'primary' | 'split'>>;
    editorGrid: EditorGroupNode;
    setEditorGrid: React.Dispatch<React.SetStateAction<EditorGroupNode>>;
    focusedGroupId: string;
    setFocusedGroupId: React.Dispatch<React.SetStateAction<string>>;
    setEditorMountedSeq: React.Dispatch<React.SetStateAction<number>>;
    setCursorPos: React.Dispatch<React.SetStateAction<{ line: number; column: number }>>;
    setQuickOpenState: React.Dispatch<React.SetStateAction<{ isOpen: boolean; mode: 'files' | 'commands' }>>;
    setShowTaskRunnerModal: React.Dispatch<React.SetStateAction<boolean>>;
    setFormatOnSave: React.Dispatch<React.SetStateAction<boolean>>;
    formatOnSaveRef: React.MutableRefObject<boolean>;
    formatActiveDocRef: React.MutableRefObject<() => void>;
    updateFileContentRef: React.MutableRefObject<(path: string, content: string) => void>;
    closeFileRef: React.MutableRefObject<(filePath: string) => void>;
    saveFileToBackendRef: React.MutableRefObject<(path: string, content: string, filename?: string) => Promise<void>>;
    lspChangeTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
    refreshFileTree: () => Promise<void>;
    extensionHost: {
        registerExtensionProviders: (m: typeof monaco) => void;
        formatDocumentWithExtensions: (filePath: string, content: string, tabSize: number) => Promise<string | null>;
    };
    customMonacoThemeId: string | null;
    themeMode: ThemeMode;
    tabSize: number;
    minimap: boolean;
}

/**
 * Manages Monaco mounting/actions/keybindings, editor buffer edits & saves,
 * split editor groups, large-file chunk pagination, and document formatting.
 */
export function useEditorTabsAndSplitController(params: UseEditorTabsAndSplitControllerParams) {
    const {
        rootPath,
        rootPathRef,
        workspaceRootsRef,
        rootHandleRef,
        editorRef,
        splitEditorRef,
        monacoApiRef,
        inlineProviderDisposableRef,
        markerDisposableRef,
        syncHunkPositionsRef,
        syncConflictPositionsRef,
        syncMonacoMarkersRef,
        onGoToFileRef,
        handleInlineEditOpenRef,
        handleSelectionCodeActionRef,
        handleRequestCloseTabRef,
        handleToggleBreakpointRef,
        selectedLlmModelRef,
        setOpenFiles,
        openFilesRef,
        activeFile,
        setActiveFile,
        activeFileRef,
        splitEditorFile,
        setSplitEditorFile,
        focusedEditorPane,
        setFocusedEditorPane,
        editorGrid,
        setEditorGrid,
        focusedGroupId,
        setFocusedGroupId,
        setEditorMountedSeq,
        setCursorPos,
        setQuickOpenState,
        setShowTaskRunnerModal,
        setFormatOnSave,
        formatOnSaveRef,
        formatActiveDocRef,
        updateFileContentRef,
        closeFileRef,
        saveFileToBackendRef,
        lspChangeTimerRef,
        refreshFileTree,
        extensionHost,
        customMonacoThemeId,
        themeMode,
        tabSize,
        minimap,
    } = params;

    const updateFileContent = (path: string, content: string) => {
        setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, content, modified: true } : f));
    };
    updateFileContentRef.current = updateFileContent;

    const closeFile = (path: string) => {
        lspDidClose(path, resolveRootForFile(path, workspaceRootsRef.current, rootPathRef.current));
        setOpenFiles(prev => {
            const remaining = prev.filter(f => f.path !== path);
            let nextPrimary = activeFileRef.current;
            if (activeFileRef.current === path && remaining.length > 0) {
                nextPrimary = remaining[remaining.length - 1].path;
                setActiveFile(nextPrimary);
            } else if (remaining.length === 0) {
                nextPrimary = null;
                setActiveFile(null);
            }
            setSplitEditorFile((cur) => resolveSplitAfterClose(remaining.map((f) => f.path), cur, nextPrimary));
            return remaining;
        });
    };
    closeFileRef.current = closeFile;

    const handleEditorChange = (value: string, explicitPath?: string | null) => {
        const targetPath = explicitPath || activeFile;
        if (!targetPath) return;
        updateFileContent(targetPath, value);
        const changedPath = targetPath;
        if (lspChangeTimerRef.current) clearTimeout(lspChangeTimerRef.current);
        lspChangeTimerRef.current = setTimeout(() => {
            lspDidChange(changedPath, value, resolveRootForFile(changedPath, workspaceRootsRef.current, rootPathRef.current));
        }, 300);
    };

    const saveFileToBackend = async (path: string, content: string, filename?: string) => {
        try {
            const isPackagedApp = Boolean((typeof window !== 'undefined' && (window.electronAPI || (window as any).api)?.system?.isPackaged)) || (typeof window !== 'undefined' && window.location?.protocol === 'file:');
            const saveDir = rootPath || (isPackagedApp ? '' : 'D:\\All Projects\\My AI Agent');

            if (window.electronAPI?.fs) {
                const isAbs = /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/');
                if (!isAbs && !saveDir) {
                    console.warn('Cannot save relative file without an open workspace folder:', path);
                    return;
                }
                const targetPath = isAbs ? path : (filename ? `${saveDir}\\${filename}` : path);
                await window.electronAPI.fs.writeFile(targetPath, content);

                setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, modified: false } : f));
                console.log('✅ File saved via Electron:', targetPath);

                if (rootPath) refreshFileTree();
                return;
            }

            const response = await fetch(backendUrl('/api/save-file'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    path: rootPath ? path : `generated/${filename || path.split('/').pop()}`,
                    content,
                    directory: saveDir
                })
            });
            if (response.ok) {
                setOpenFiles(prev => prev.map(f => f.path === path ? { ...f, modified: false } : f));
                console.log('File saved to:', saveDir);
                if (rootHandleRef.current) {
                    refreshFileTree();
                }
            }
        } catch (err) {
            console.error('Failed to save file:', err);
        }
    };
    saveFileToBackendRef.current = saveFileToBackend;

    const toggleFormatOnSave = useCallback(() => {
        setFormatOnSave((prev) => {
            const next = !prev;
            safeSet('shilpi_format_on_save', next ? '1' : '0');
            return next;
        });
    }, []);

    const formatActiveDocument = useCallback(async (
        explicitPath?: string | null,
        explicitEditor?: monaco.editor.IStandaloneCodeEditor | null
    ): Promise<string | null> => {
        const targetIsSplit = !explicitPath && focusedEditorPane === 'split' && Boolean(splitEditorFile);
        const targetPath = explicitPath || (targetIsSplit ? splitEditorFile : activeFileRef.current);
        if (!targetPath) return null;
        const targetEd = explicitEditor || (targetIsSplit && splitEditorRef.current ? splitEditorRef.current : editorRef.current);
        const fileObj = openFilesRef.current.find((f) => f.path === targetPath);
        if (!fileObj || fileObj.isDiff || fileObj.isBinary) return fileObj?.content ?? null;

        const beforeVal = targetEd?.getModel()?.getValue() ?? fileObj.content;
        try {
            const extFormatted = await extensionHost.formatDocumentWithExtensions(targetPath, beforeVal, tabSize);
            if (extFormatted !== null && extFormatted !== beforeVal) {
                const model = targetEd?.getModel();
                if (model) model.setValue(extFormatted);
                updateFileContent(targetPath, extFormatted);
                return extFormatted;
            }
        } catch {
            // Fall through to Monaco / deterministic formatter
        }
        try {
            const act = targetEd?.getAction('editor.action.formatDocument');
            if (act) {
                await act.run();
            }
        } catch {
            // Fall through to deterministic cleanup formatter
        }

        const afterMonaco = targetEd?.getModel()?.getValue() ?? beforeVal;
        if (afterMonaco !== beforeVal) {
            updateFileContent(targetPath, afterMonaco);
            return afterMonaco;
        }

        const cleaned = formatTextDeterministic(afterMonaco, fileObj.language || getLanguage(targetPath), tabSize);
        if (cleaned !== afterMonaco) {
            const model = targetEd?.getModel();
            if (model) {
                model.setValue(cleaned);
            }
            updateFileContent(targetPath, cleaned);
            return cleaned;
        }
        return afterMonaco;
    }, [focusedEditorPane, splitEditorFile, tabSize, extensionHost]);
    formatActiveDocRef.current = () => { void formatActiveDocument(); };

    const handleSaveActiveFile = async () => {
        const targetPath = (focusedEditorPane === 'split' && splitEditorFile) ? splitEditorFile : activeFileRef.current;
        if (!targetPath) return;
        const current = openFilesRef.current.find(f => f.path === targetPath);
        if (!current) return;
        let contentToSave = current.content;
        if (formatOnSaveRef.current && !current.isDiff && !current.isBinary) {
            const formatted = await formatActiveDocument(current.path);
            if (formatted !== null) {
                contentToSave = formatted;
            }
        }
        await saveFileToBackend(current.path, contentToSave, current.name);
    };

    const handleEditorDidMount = (editor: monaco.editor.IStandaloneCodeEditor, monacoInstance?: typeof monaco) => {
        editorRef.current = editor;
        const m = monacoInstance || monaco;
        monacoApiRef.current = m;
        registerMonacoThemes(m);
        registerMonacoThemes(monaco);
        registerLanguageCompletions(m);
        registerLspBridge(m, {
            getWorkspaceRoot: (filePath) => resolveRootForFile(filePath, workspaceRootsRef.current, rootPathRef.current),
            onGoToFile: (filePath, line, column) => {
                void onGoToFileRef.current?.(filePath, line, column);
            },
        });
        extensionHost.registerExtensionProviders(m);
        m.editor.setTheme(customMonacoThemeId || (themeMode === 'dark' ? 'neural-dark' : 'neural-light'));
        markerDisposableRef.current?.dispose();
        markerDisposableRef.current = m.editor.onDidChangeMarkers(() => {
            syncMonacoMarkersRef.current(m);
        });
        syncMonacoMarkersRef.current(m);
        editor.updateOptions({
            'semanticHighlighting.enabled': true,
            minimap: {
                enabled: minimap,
                side: 'right',
                size: 'proportional',
                renderCharacters: true,
                scale: 1,
                maxColumn: 120,
                showSlider: 'always',
                autohide: 'none',
            },
        });
        editor.layout();
        inlineProviderDisposableRef.current?.dispose();
        inlineProviderDisposableRef.current = registerInlineCompletionProvider(editor, {
            getFilePath: () => activeFileRef.current,
            getModelName: () => selectedLlmModelRef.current,
        });

        editor.onDidChangeCursorPosition((e) => {
            setCursorPos({ line: e.position.lineNumber, column: e.position.column });
        });
        editor.onDidScrollChange(() => {
            syncHunkPositionsRef.current();
            syncConflictPositionsRef.current();
        });
        editor.onDidLayoutChange(() => {
            syncHunkPositionsRef.current();
            syncConflictPositionsRef.current();
        });
        setEditorMountedSeq((n) => n + 1);

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            console.log('💾 Ctrl+S triggered');
            void handleSaveActiveFile();
        });

        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => {
            setQuickOpenState({ isOpen: true, mode: 'files' });
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
            const sel = editor.getSelection();
            if (sel && !sel.isEmpty()) {
                handleInlineEditOpenRef.current?.();
            } else {
                setQuickOpenState({ isOpen: true, mode: 'commands' });
            }
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP, () => {
            setQuickOpenState({ isOpen: true, mode: 'commands' });
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW, () => {
            if (activeFileRef.current) handleRequestCloseTabRef.current(activeFileRef.current);
        });

        editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyT, () => {
            setShowTaskRunnerModal(true);
        });

        editor.addAction({
            id: 'shilpi.inlineEdit',
            label: 'Shilpi: Inline Edit (Ctrl+K)',
            contextMenuGroupId: 'navigation',
            contextMenuOrder: 1.5,
            run: () => {
                handleInlineEditOpenRef.current?.();
            },
        });
        editor.addAction({
            id: 'shilpi.addSelectionToChat',
            label: 'Shilpi: Add Selection to Chat (Ctrl+L)',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL],
            contextMenuGroupId: 'navigation',
            contextMenuOrder: 1.6,
            run: () => {
                handleSelectionCodeActionRef.current?.('add');
            },
        });
        editor.addAction({
            id: 'shilpi.explainSelection',
            label: 'Shilpi: Explain Selection',
            precondition: 'editorHasSelection',
            contextMenuGroupId: 'navigation',
            contextMenuOrder: 1.7,
            run: () => {
                handleSelectionCodeActionRef.current?.('explain');
            },
        });
        editor.addAction({
            id: 'shilpi.fixSelection',
            label: 'Shilpi: Fix Selection',
            precondition: 'editorHasSelection',
            contextMenuGroupId: 'navigation',
            contextMenuOrder: 1.8,
            run: () => {
                handleSelectionCodeActionRef.current?.('fix');
            },
        });

        editor.onMouseDown((e) => {
            if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
                const line = e.target.position?.lineNumber;
                const targetPath = activeFileRef.current;
                if (line && targetPath) {
                    handleToggleBreakpointRef.current(targetPath, line);
                }
            }
        });
    };

    const handleSplitGroup = useCallback(
        (groupId: string, direction: SplitDirection, explicitPath?: string | null) => {
            const target = explicitPath || activeFileRef.current || openFilesRef.current[0]?.path || null;
            if (!target) return;
            setEditorGrid((prev) => {
                const res = splitEditorGroup(prev, groupId || 'group-primary', direction, target);
                setFocusedGroupId(res.newGroupId);
                return res.root;
            });
            setSplitEditorFile(target);
            setFocusedEditorPane('split');
        },
        []
    );

    const handleCloseGroup = useCallback((groupId: string) => {
        setEditorGrid((prev) => {
            const res = closeEditorGroup(prev, groupId);
            setFocusedGroupId(res.nextFocusId);
            const remaining = collectGridGroups(res.root);
            if (remaining.length <= 1) {
                setSplitEditorFile(null);
                setFocusedEditorPane('primary');
            } else {
                const sec = remaining.find((g) => g.id !== 'group-primary');
                setSplitEditorFile(sec?.activeTab || null);
            }
            return res.root;
        });
    }, []);

    const handleSelectGroupFile = useCallback((groupId: string, filePath: string) => {
        if (groupId === 'group-primary') {
            setActiveFile(filePath);
        } else {
            setSplitEditorFile(filePath);
        }
        setEditorGrid((prev) => setGroupActiveFile(prev, groupId, filePath));
    }, []);

    const handleCloseGroupTab = useCallback((groupId: string, filePath: string) => {
        setEditorGrid((prev) => {
            const res = closeTabInGroup(prev, groupId, filePath);
            setFocusedGroupId(res.nextFocusId);
            const remaining = collectGridGroups(res.root);
            if (remaining.length <= 1) {
                setSplitEditorFile(null);
                setFocusedEditorPane('primary');
            }
            return res.root;
        });
    }, []);

    const handleResizeSplit = useCallback((splitId: string, sizes: number[]) => {
        setEditorGrid((prev) => setSplitGroupSizes(prev, splitId, sizes));
        window.requestAnimationFrame(() => {
            editorRef.current?.layout();
            splitEditorRef.current?.layout();
        });
    }, []);

    const handleMoveTabToGroup = useCallback((sourceGroupId: string, targetGroupId: string, filePath: string) => {
        if (targetGroupId === 'group-primary') {
            setActiveFile(filePath);
        } else {
            setSplitEditorFile(filePath);
        }
        setEditorGrid((prev) => moveTabBetweenGroups(prev, sourceGroupId, targetGroupId, filePath));
        setFocusedGroupId(targetGroupId);
        setFocusedEditorPane(targetGroupId === 'group-primary' ? 'primary' : 'split');
    }, []);

    const handleSplitEditorRight = useCallback(
        (explicitPath?: string | null) => {
            const target = explicitPath || activeFileRef.current || openFilesRef.current[0]?.path || null;
            if (!target) return;
            const groupCount = collectGridGroups(editorGrid).length;
            if (!explicitPath && (splitEditorFile || groupCount > 1)) {
                setEditorGrid(createInitialEditorGrid(activeFileRef.current).root);
                setFocusedGroupId('group-primary');
                setSplitEditorFile(null);
                setFocusedEditorPane('primary');
                return;
            }
            handleSplitGroup(focusedGroupId || 'group-primary', 'horizontal', target);
        },
        [editorGrid, focusedGroupId, handleSplitGroup, splitEditorFile]
    );

    const handleSplitEditorDown = useCallback(
        (explicitPath?: string | null) => {
            handleSplitGroup(focusedGroupId || 'group-primary', 'vertical', explicitPath);
        },
        [focusedGroupId, handleSplitGroup]
    );

    const handlePopOutTab = useCallback(
        (tabPath?: string | null) => {
            const targetPath = tabPath || activeFileRef.current;
            if (!targetPath) return;
            const fileObj = openFilesRef.current.find((f) => isSamePath(f.path, targetPath));
            if (!fileObj || fileObj.isBinary || fileObj.isDiff) return;
            const siblingTabs = openFilesRef.current
                .filter((f) => !f.isBinary && !f.isDiff)
                .map((f) => ({
                    filePath: f.path,
                    title: f.name,
                    content: f.content || '',
                    language: f.language || getLanguage(f.name),
                    isReadOnly: Boolean(f.isLargeReadOnly),
                }));
            void (window.electronAPI as any)?.window?.openDetachedEditor?.({
                filePath: fileObj.path,
                title: fileObj.name,
                content: fileObj.content || '',
                language: fileObj.language || getLanguage(fileObj.name),
                themeMode,
                isReadOnly: Boolean(fileObj.isLargeReadOnly),
                rootPath: rootPathRef.current,
                tabs: siblingTabs,
            });
        },
        [themeMode]
    );

    const handleNavigateLargeFileChunk = useCallback(async (filePath: string, nextOffsetBytes: number) => {
        try {
            const readChunk = window.electronAPI?.fs?.readFileChunk;
            if (!readChunk) return;
            const res = await readChunk({
                filePath,
                offsetBytes: Math.max(0, nextOffsetBytes),
                lengthBytes: 512 * 1024,
            });
            setOpenFiles((prev) =>
                prev.map((f) =>
                    isSamePath(f.path, filePath)
                        ? {
                              ...f,
                              content: res.content,
                              isLargeReadOnly: true,
                              fileSizeBytes: res.sizeBytes,
                              chunkOffsetBytes: res.offsetBytes,
                          }
                        : f
                )
            );
        } catch (err) {
            console.warn('Failed to page large file chunk:', err);
        }
    }, []);

    return {
        updateFileContent,
        closeFile,
        handleEditorChange,
        saveFileToBackend,
        toggleFormatOnSave,
        formatActiveDocument,
        handleSaveActiveFile,
        handleEditorDidMount,
        handleSplitGroup,
        handleCloseGroup,
        handleSelectGroupFile,
        handleCloseGroupTab,
        handleResizeSplit,
        handleMoveTabToGroup,
        handleSplitEditorRight,
        handleSplitEditorDown,
        handlePopOutTab,
        handleNavigateLargeFileChunk,
    };
}
