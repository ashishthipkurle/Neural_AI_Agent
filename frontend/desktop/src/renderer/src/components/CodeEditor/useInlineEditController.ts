import { useCallback, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import { backendUrl } from '../../lib/backendUrl';
import { getLanguageForFile } from '../../lib/languageMap';
import type { InlineEditStatus } from './InlineEditWidget';
import { isSamePath, resolveRootForFile } from './workspaceTreeHelpers';
import type { OpenFile } from './sessionPersistence';

export interface InlineEditDataState {
    filePath: string;
    selectedCode: string;
    newCode: string;
    explanation?: string;
    initialInstruction?: string;
    range: { startLine: number; startCol: number; endLine: number; endCol: number };
    anchorPos?: { top: number; left: number };
    errorMessage?: string;
}

export interface UseInlineEditControllerParams {
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    activeFileRef: React.MutableRefObject<string | null>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    workspaceRootsRef: React.MutableRefObject<string[]>;
    rootPathRef: React.MutableRefObject<string | null>;
    rootPath: string | null;
    selectedLlmModelRef: React.MutableRefObject<string>;
    selectedLlmModel: string;
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
    setQuickOpenState: React.Dispatch<React.SetStateAction<{ isOpen: boolean; mode: 'files' | 'commands' }>>;
    lspDidChange: (filePath: string, content: string, rootPath: string | null) => void;
    executeAgentPromptRef: React.MutableRefObject<((promptText: string, options?: any) => Promise<void>) | null>;
}

/**
 * Manages Ctrl+K inline edit widget state, streaming SSE/NDJSON edits,
 * selection quick-actions (`add` / `explain` / `fix`), and Monaco range edits.
 */
export function useInlineEditController({
    editorRef,
    activeFileRef,
    openFilesRef,
    workspaceRootsRef,
    rootPathRef,
    rootPath,
    selectedLlmModelRef,
    selectedLlmModel,
    setOpenFiles,
    setShowAgent,
    setQuickOpenState,
    lspDidChange,
    executeAgentPromptRef,
}: UseInlineEditControllerParams) {
    const [inlineEditVisible, setInlineEditVisible] = useState(false);
    const [inlineEditStatus, setInlineEditStatus] = useState<InlineEditStatus>('input');
    const [inlineEditData, setInlineEditData] = useState<InlineEditDataState | null>(null);
    const inlineEditAbortRef = useRef<AbortController | null>(null);
    const handleInlineEditOpenRef = useRef<((initialInstruction?: string) => void) | null>(null);
    const [composerDraftRequest, setComposerDraftRequest] = useState<{ nonce: number; text: string } | null>(null);
    const handleSelectionCodeActionRef = useRef<((mode: 'add' | 'explain' | 'fix') => void) | null>(null);

    const handleInlineEditOpen = useCallback(
        (initialInstruction?: string, opts?: { allowEmptySelection?: boolean }) => {
            const editor = editorRef.current;
            const targetFile = activeFileRef.current;
            if (!editor || !targetFile) return;
            const sel = editor.getSelection();
            if (!sel || (sel.isEmpty() && !opts?.allowEmptySelection)) {
                setQuickOpenState({ isOpen: true, mode: 'commands' });
                return;
            }
            const model = editor.getModel();
            if (!model) return;
            const selectedText = sel.isEmpty() ? '' : model.getValueInRange(sel);
            const visPos = editor.getScrolledVisiblePosition({
                lineNumber: sel.startLineNumber,
                column: sel.startColumn,
            });
            const layout = editor.getLayoutInfo();
            const anchorTop = visPos
                ? Math.min(Math.max(12, visPos.top + visPos.height + 6), Math.max(40, layout.height - 260))
                : 24;
            const anchorLeft = visPos
                ? Math.min(Math.max(24, visPos.left), Math.max(24, layout.width - 490))
                : undefined;

            inlineEditAbortRef.current?.abort();
            setInlineEditData({
                filePath: targetFile,
                selectedCode: selectedText,
                newCode: '',
                explanation: undefined,
                initialInstruction,
                range: {
                    startLine: sel.startLineNumber,
                    startCol: sel.startColumn,
                    endLine: sel.endLineNumber,
                    endCol: sel.endColumn,
                },
                anchorPos: anchorLeft !== undefined ? { top: anchorTop, left: anchorLeft } : { top: anchorTop, left: 48 },
            });
            setInlineEditStatus('input');
            setInlineEditVisible(true);
        },
        [activeFileRef, editorRef, setQuickOpenState]
    );

    handleInlineEditOpenRef.current = (initialInstruction?: string) =>
        handleInlineEditOpen(initialInstruction, { allowEmptySelection: true });

    handleSelectionCodeActionRef.current = (mode: 'add' | 'explain' | 'fix') => {
        const ed = editorRef.current;
        const targetPath = activeFileRef.current;
        const sel = ed?.getSelection();
        const model = ed?.getModel();
        const selected = sel && !sel.isEmpty() && model ? model.getValueInRange(sel) : '';
        const fallbackCode = selected || model?.getValue()?.slice(0, 4000) || '';
        if (!fallbackCode.trim()) return;

        const lang = getLanguageForFile(targetPath || '');
        const rel =
            targetPath && rootPath
                ? targetPath.replace(rootPath, '').replace(/^[\\/]+/, '')
                : targetPath || 'untitled';
        const rangeTag = sel && !sel.isEmpty() ? `#L${sel.startLineNumber}-L${sel.endLineNumber}` : '';
        const snippetBlock = `\`${rel}${rangeTag}\`\n\`\`\`${lang}\n${fallbackCode}\n\`\`\``;

        setShowAgent(true);
        if (mode === 'add') {
            setComposerDraftRequest({ nonce: Date.now(), text: snippetBlock });
            return;
        }
        const prompt =
            mode === 'explain'
                ? `/explain Explain the following code clearly:\n\n${snippetBlock}`
                : `/fix Diagnose and fix issues in the following code:\n\n${snippetBlock}`;
        void executeAgentPromptRef.current?.(prompt);
    };

    const handleInlineEditSubmit = useCallback(
        async (instruction: string) => {
            if (!inlineEditData) return;
            const targetFile = inlineEditData.filePath;
            setInlineEditStatus('generating');
            setInlineEditData((prev) =>
                prev ? { ...prev, newCode: '', explanation: undefined, errorMessage: undefined } : prev
            );
            const abortCtrl = new AbortController();
            inlineEditAbortRef.current = abortCtrl;

            let terminalState: 'preview' | 'error' | null = null;
            try {
                const fileContent = openFilesRef.current.find((f) => isSamePath(f.path, targetFile))?.content || '';
                const lang = getLanguageForFile(targetFile);
                const resp = await fetch(backendUrl('/api/copilot/inline-edit'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        file_path: targetFile,
                        file_content: fileContent,
                        original_code: inlineEditData.selectedCode,
                        instruction,
                        language: lang,
                        selection_start_line: inlineEditData.range.startLine,
                        selection_end_line: inlineEditData.range.endLine,
                        model_name: selectedLlmModelRef.current || selectedLlmModel,
                    }),
                    signal: abortCtrl.signal,
                });
                if (!resp.ok) {
                    const errText = await resp.text().catch(() => '');
                    throw new Error(errText || `HTTP ${resp.status}`);
                }

                const reader = resp.body?.getReader();
                if (!reader) throw new Error('No response body');
                const decoder = new TextDecoder();
                let buffer = '';
                let accumulated = '';

                setInlineEditStatus('streaming');

                const handleLine = (rawLine: string) => {
                    const trimmed = rawLine.trim();
                    if (!trimmed) return;
                    try {
                        const evt = JSON.parse(trimmed);
                        if (evt.type === 'chunk') {
                            accumulated += evt.text || '';
                            setInlineEditData((prev) => (prev ? { ...prev, newCode: accumulated } : prev));
                        } else if (evt.type === 'done') {
                            const finalCode = typeof evt.newCode === 'string' ? evt.newCode : accumulated;
                            terminalState = 'preview';
                            setInlineEditData((prev) =>
                                prev ? { ...prev, newCode: finalCode, explanation: evt.explanation } : prev
                            );
                            setInlineEditStatus('preview');
                        } else if (evt.type === 'error') {
                            terminalState = 'error';
                            setInlineEditData((prev) =>
                                prev ? { ...prev, errorMessage: evt.message || 'Inline edit failed' } : prev
                            );
                            setInlineEditStatus('error');
                        }
                    } catch {
                        // Ignore partial NDJSON line
                    }
                };

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    const parts = buffer.split('\n');
                    buffer = parts.pop() || '';
                    for (const line of parts) handleLine(line);
                }
                if (buffer.trim()) handleLine(buffer);

                if (!terminalState) {
                    if (accumulated.trim()) {
                        setInlineEditStatus('preview');
                    } else {
                        setInlineEditData((prev) =>
                            prev ? { ...prev, errorMessage: 'No edit produced by model.' } : prev
                        );
                        setInlineEditStatus('error');
                    }
                }
            } catch (err: any) {
                if (err?.name === 'AbortError') return;
                setInlineEditData((prev) =>
                    prev ? { ...prev, errorMessage: err?.message || 'Inline edit failed' } : prev
                );
                setInlineEditStatus('error');
            } finally {
                if (inlineEditAbortRef.current === abortCtrl) {
                    inlineEditAbortRef.current = null;
                }
            }
        },
        [inlineEditData, openFilesRef, selectedLlmModel, selectedLlmModelRef]
    );

    const handleInlineEditAccept = useCallback(() => {
        if (!inlineEditData) return;
        const { filePath: targetFile, range, newCode } = inlineEditData;
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (editor && model && isSamePath(activeFileRef.current, targetFile)) {
            const monacoRange = new monaco.Range(
                range.startLine,
                range.startCol,
                range.endLine,
                range.endCol
            );
            model.pushEditOperations([], [{ range: monacoRange, text: newCode }], () => null);
            const updatedValue = model.getValue();
            setOpenFiles((prev) => {
                const next = prev.map((f) =>
                    isSamePath(f.path, targetFile) ? { ...f, content: updatedValue, modified: true } : f
                );
                openFilesRef.current = next;
                return next;
            });
            lspDidChange(targetFile, updatedValue, resolveRootForFile(targetFile, workspaceRootsRef.current, rootPathRef.current));
        } else {
            setOpenFiles((prev) => {
                const next = prev.map((f) => {
                    if (!isSamePath(f.path, targetFile)) return f;
                    const lines = f.content.split('\n');
                    const sIdx = Math.max(0, range.startLine - 1);
                    const eIdx = Math.max(sIdx, range.endLine - 1);
                    const prefix = (lines[sIdx] || '').slice(0, Math.max(0, range.startCol - 1));
                    const suffix = (lines[eIdx] || '').slice(Math.max(0, range.endCol - 1));
                    const updated = [...lines.slice(0, sIdx), prefix + newCode + suffix, ...lines.slice(eIdx + 1)].join('\n');
                    lspDidChange(targetFile, updated, resolveRootForFile(targetFile, workspaceRootsRef.current, rootPathRef.current));
                    return { ...f, content: updated, modified: true };
                });
                openFilesRef.current = next;
                return next;
            });
        }
        setInlineEditVisible(false);
        setInlineEditData(null);
        setInlineEditStatus('input');
    }, [activeFileRef, editorRef, inlineEditData, lspDidChange, openFilesRef, rootPathRef, setOpenFiles, workspaceRootsRef]);

    const handleInlineEditReject = useCallback(() => {
        inlineEditAbortRef.current?.abort();
        inlineEditAbortRef.current = null;
        setInlineEditVisible(false);
        setInlineEditData(null);
        setInlineEditStatus('input');
    }, []);

    return {
        inlineEditVisible,
        inlineEditStatus,
        inlineEditData,
        handleInlineEditOpenRef,
        composerDraftRequest,
        setComposerDraftRequest,
        handleSelectionCodeActionRef,
        handleInlineEditOpen,
        handleInlineEditSubmit,
        handleInlineEditAccept,
        handleInlineEditReject,
    };
}
