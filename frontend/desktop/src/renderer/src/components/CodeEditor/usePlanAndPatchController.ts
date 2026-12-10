import * as monaco from 'monaco-editor';
import { backendUrl } from '../../lib/backendUrl';
import { getLanguageForFile } from '../../lib/languageMap';
import type { EditorStateManager } from './editor-core/editorStateManager';
import type { EditorStage, ImplementationPlan, PatchEntry } from './editor-core/types';
import { applyUnifiedDiff, extractChangedLineNumbers, UnifiedDiffApplyError } from './editor-core/unifiedDiff';
import type { OpenFile } from './sessionPersistence';

export interface UsePlanAndPatchControllerParams {
    rootPath: string | null;
    activeFile: string | null;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    selectedLlmModel: string;
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    editorStateRef: React.MutableRefObject<EditorStateManager>;
    pendingPlan: ImplementationPlan | null;
    setPendingPlan: React.Dispatch<React.SetStateAction<ImplementationPlan | null>>;
    setShowPlanModal: React.Dispatch<React.SetStateAction<boolean>>;
    pendingPatches: PatchEntry[];
    setPendingPatches: React.Dispatch<React.SetStateAction<PatchEntry[]>>;
    setChangedFiles: React.Dispatch<React.SetStateAction<Set<string>>>;
    setAiChangedLinesByFile: React.Dispatch<React.SetStateAction<Record<string, number[]>>>;
    setDiffPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setEditorStage: React.Dispatch<React.SetStateAction<EditorStage>>;
    setStageMessage: React.Dispatch<React.SetStateAction<string>>;
    setAgentMessages: React.Dispatch<React.SetStateAction<{ role: 'user' | 'agent'; text: string }[]>>;
    lastRefactorRequest: string;
    clearAIDecorations: () => void;
    applyAIDecorations: (changedLineNumbers: number[]) => void;
    insertFileIntoTree: (filePath: string) => void;
    saveFileToBackend: (filePath: string, content: string, filename?: string) => Promise<void>;
}

/**
 * Coordinates plan approval patch generation and disk application/rejection
 * across single and multi-file patch proposals.
 */
export function usePlanAndPatchController({
    rootPath,
    activeFile,
    openFiles,
    setOpenFiles,
    setActiveFile,
    selectedLlmModel,
    editorRef,
    editorStateRef,
    pendingPlan,
    setPendingPlan,
    setShowPlanModal,
    pendingPatches,
    setPendingPatches,
    setChangedFiles,
    setAiChangedLinesByFile,
    setDiffPreviewOpen,
    setEditorStage,
    setStageMessage,
    setAgentMessages,
    lastRefactorRequest,
    clearAIDecorations,
    applyAIDecorations,
    insertFileIntoTree,
    saveFileToBackend,
}: UsePlanAndPatchControllerParams) {
    const fileExistsOnDisk = async (filePath: string): Promise<boolean> => {
        if (openFiles.some((f) => f.path === filePath)) return true;
        try {
            if (window.electronAPI?.fs) {
                await window.electronAPI.fs.readFile(filePath);
                return true;
            }
            const response = await fetch(backendUrl(`/api/read-file?path=${encodeURIComponent(filePath)}`));
            return response.ok;
        } catch {
            return false;
        }
    };

    const readFileContent = async (filePath: string): Promise<string> => {
        const open = openFiles.find((f) => f.path === filePath);
        if (open) return open.content;
        if (window.electronAPI?.fs) {
            return await window.electronAPI.fs.readFile(filePath);
        }
        const response = await fetch(backendUrl(`/api/read-file?path=${encodeURIComponent(filePath)}`));
        if (!response.ok) throw new Error(`Failed to read file: ${filePath}`);
        const data = await response.json();
        return data.content || '';
    };

    const ensureOpenFile = async (filePath: string): Promise<void> => {
        if (openFiles.some((f) => f.path === filePath)) return;
        const name = filePath.split(/[\\/]/).pop() || filePath;
        const content = await readFileContent(filePath);
        setOpenFiles((prev) => {
            if (prev.some((f) => f.path === filePath)) return prev;
            return [...prev, { path: filePath, name, content, language: getLanguageForFile(name), modified: false }];
        });
    };

    const resolvePlanPath = (planPath: string): string => {
        const raw = (planPath || '').trim();
        if (!raw) return raw;
        const normalized = raw.replace(/\//g, '\\');
        if (/^[a-zA-Z]:\\/.test(normalized)) return normalized;
        if (rootPath) return `${rootPath}\\${normalized}`;
        return normalized;
    };

    const extractFirstCodeBlock = (text: string): string | null => {
        const m = /```(?:\w+)?\n([\s\S]*?)```/m.exec(text || '');
        return m ? (m[1] || '').trim() : null;
    };

    const createUnifiedDiffForNewFile = (filePath: string, content: string): string => {
        const lines = (content ?? '').replace(/\r\n/g, '\n').split('\n');
        const newCount = content.length === 0 ? 0 : lines.length;
        return [`--- ${filePath}`, `+++ ${filePath}`, `@@ -0,0 +1,${newCount} @@`, ...lines.map((l) => `+${l}`)].join('\n');
    };

    const generateNewFileContent = async (plan: ImplementationPlan, filePath: string, requestText: string): Promise<string> => {
        setEditorStage('generating_patch');
        setStageMessage(`Generating new file: ${filePath.split(/[\\/]/).pop() || filePath}...`);

        const response = await fetch(backendUrl('/api/code'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: `You are an AI coding agent inside an IDE.\n\nGenerate ONLY the complete contents for this NEW file.\n\nFile path: ${filePath}\nLanguage hint: ${getLanguageForFile(filePath)}\n\nPlan objective: ${plan.objective}\nUser request: ${requestText}\n\nRules:\n- Output ONLY the file contents.\n- No markdown.\n- No explanations.\n`,
                ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {}),
            }),
        });

        const data = await response.json();
        const raw = String(data?.response ?? '').trim();
        const codeBlock = extractFirstCodeBlock(raw);
        const content = (codeBlock ?? raw).replace(/\r\n/g, '\n');
        if (!content.trim()) throw new Error(`Generated new file is empty: ${filePath}`);
        return content.endsWith('\n') ? content : `${content}\n`;
    };

    const generatePatchForFile = async (plan: ImplementationPlan, filePath: string, fileContent: string, originalMessage: string) => {
        const name = filePath.split(/[\\/]/).pop() || filePath;
        setEditorStage('generating_patch');
        setStageMessage(`Generating deterministic patch for ${name}...`);

        const response = await fetch(backendUrl('/api/copilot/refactor'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file_content: fileContent,
                cursor_line: editorRef.current?.getPosition()?.lineNumber || 1,
                cursor_column: editorRef.current?.getPosition()?.column || 1,
                language: getLanguageForFile(filePath),
                file_path: filePath,
                selection: fileContent,
                user_input: `${plan.objective}\n\nUser request: ${originalMessage}`,
                ...(selectedLlmModel !== 'auto' ? { model_name: selectedLlmModel } : {}),
            }),
        });

        const data = await response.json();
        if (!data?.diff) throw new Error('No diff returned');

        setEditorStage('validating');
        setStageMessage('Validating patch applies cleanly...');

        let patchedContent: string;
        try {
            patchedContent = applyUnifiedDiff(fileContent, data.diff);
        } catch (e: any) {
            const msg = e instanceof UnifiedDiffApplyError ? e.message : String(e?.message ?? e);
            throw new Error(`Diff validation failed: ${msg}`);
        }

        return {
            filePath,
            originalContent: fileContent,
            patchedContent,
            unifiedDiff: data.diff,
            proposalId: data.proposal_id,
            changedLineNumbers: extractChangedLineNumbers(data.diff),
        } satisfies PatchEntry;
    };

    const handleApprovePlan = async () => {
        if (!pendingPlan) return;
        const approvedPlan = pendingPlan;
        setShowPlanModal(false);

        try {
            setPendingPatches([]);
            setAiChangedLinesByFile({});
            clearAIDecorations();

            const allModify = Array.from(new Set((approvedPlan.files_to_modify || []).map(resolvePlanPath).filter(Boolean)));
            const allNew = Array.from(new Set((approvedPlan.new_files || []).map(resolvePlanPath).filter(Boolean)));

            const existingTargets: string[] = [];
            const newFileTargets: string[] = [...allNew];
            for (const fp of allModify) {
                if (await fileExistsOnDisk(fp)) existingTargets.push(fp);
                else if (!newFileTargets.includes(fp)) newFileTargets.push(fp);
            }

            if (existingTargets.length + newFileTargets.length === 0) {
                setAgentMessages((prev) => [...prev, { role: 'agent', text: 'Plan contains no files to modify or create.' }]);
                return;
            }

            setAgentMessages((prev) => [
                ...prev,
                {
                    role: 'agent',
                    text: `🔄 Plan approved. Generating patches for ${existingTargets.length} existing file${existingTargets.length !== 1 ? 's' : ''}${newFileTargets.length > 0 ? ` and ${newFileTargets.length} new file${newFileTargets.length !== 1 ? 's' : ''}` : ''}...`,
                },
            ]);

            const patches: PatchEntry[] = [];
            const changedLinesMap: Record<string, number[]> = {};
            const changed = new Set<string>();

            for (const filePath of existingTargets) {
                await ensureOpenFile(filePath);
                const content = await readFileContent(filePath);
                editorStateRef.current.addSnapshot(filePath, content);
                const patch = await generatePatchForFile(approvedPlan, filePath, content, lastRefactorRequest);
                patches.push(patch);
                changedLinesMap[filePath] = patch.changedLineNumbers;
                changed.add(filePath);
                setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? { ...f, content: patch.patchedContent, modified: true } : f)));
            }

            for (const filePath of newFileTargets) {
                const newContent = await generateNewFileContent(approvedPlan, filePath, lastRefactorRequest);
                const name = filePath.split(/[\\/]/).pop() || filePath;
                const diff = createUnifiedDiffForNewFile(filePath, newContent);
                const lineNums = Array.from({ length: newContent.split('\n').length }, (_, i) => i + 1);
                patches.push({
                    filePath,
                    originalContent: '',
                    patchedContent: newContent,
                    unifiedDiff: diff,
                    proposalId: undefined,
                    changedLineNumbers: lineNums,
                    isNewFile: true,
                } as PatchEntry);
                changedLinesMap[filePath] = lineNums;
                changed.add(filePath);
                setOpenFiles((prev) => {
                    if (prev.some((f) => f.path === filePath)) return prev;
                    return [...prev, { path: filePath, name, content: newContent, language: getLanguageForFile(name), modified: true }];
                });
                insertFileIntoTree(filePath);
            }

            setPendingPatches(patches);
            setAiChangedLinesByFile(changedLinesMap);
            setChangedFiles(changed);

            const firstTarget = existingTargets[0] || newFileTargets[0];
            if (firstTarget) setActiveFile(firstTarget);

            const fileToDecorate = firstTarget || activeFile;
            if (fileToDecorate && changedLinesMap[fileToDecorate]) {
                setTimeout(() => applyAIDecorations(changedLinesMap[fileToDecorate]), 100);
            }

            setEditorStage('waiting_for_patch_approval');
            setStageMessage('Review changes in the editor. Accept or reject from the toolbar above.');
            setAgentMessages((prev) => [
                ...prev,
                {
                    role: 'agent',
                    text: `✅ Patches generated for ${patches.length} file${patches.length > 1 ? 's' : ''}. Review the highlighted changes in the editor and use the toolbar to Accept or Reject.`,
                },
            ]);
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages((prev) => [...prev, { role: 'agent', text: `Patch error: ${e.message || e}` }]);
        }
    };

    const handleRejectPlan = () => {
        setPendingPlan(null);
        setShowPlanModal(false);
        setEditorStage('idle');
        setStageMessage('');
    };

    const handleRejectPatch = () => {
        if (pendingPatches.length === 0) {
            setDiffPreviewOpen(false);
            return;
        }
        clearAIDecorations();
        setOpenFiles((prev) =>
            prev.map((f) => {
                const p = pendingPatches.find((pp) => pp.filePath === f.path);
                return p ? { ...f, content: p.originalContent, modified: false } : f;
            })
        );
        setPendingPatches([]);
        setPendingPlan(null);
        setShowPlanModal(false);
        setChangedFiles(new Set());
        setAiChangedLinesByFile({});
        setDiffPreviewOpen(false);
        setEditorStage('idle');
        setStageMessage('');
    };

    const handleApplyPatchSet = async (proposalIdsToApply: string[]) => {
        const ids = (proposalIdsToApply || []).filter(Boolean);
        try {
            setEditorStage('applying');
            setStageMessage('Applying patch to disk (approved)...');
            for (const proposalId of ids) {
                const response = await fetch(backendUrl('/api/copilot/apply-diff'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proposal_id: proposalId, user_approved: true }),
                });
                if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
            }

            const manualSaveFiles = pendingPatches.filter((p) => !p.proposalId);
            for (const nf of manualSaveFiles) {
                if (!rootPath) {
                    setAgentMessages((prev) => [...prev, { role: 'agent', text: `⚠️ Cannot save ${nf.filePath} to disk: no folder selected.` }]);
                    continue;
                }
                await saveFileToBackend(nf.filePath, nf.patchedContent);
            }

            const patchedByProposal = new Set(pendingPatches.filter((p) => p.proposalId && ids.includes(p.proposalId)).map((p) => p.filePath));
            const manualSavePaths = new Set(manualSaveFiles.map((n) => n.filePath));
            setOpenFiles((prev) => prev.map((f) => (patchedByProposal.has(f.path) || manualSavePaths.has(f.path) ? { ...f, modified: false } : f)));
            pendingPatches.forEach((p) => {
                if (p.proposalId && ids.includes(p.proposalId)) editorStateRef.current.recordAppliedPatch(p);
            });

            clearAIDecorations();
            setChangedFiles(new Set());
            setAiChangedLinesByFile({});
            setPendingPatches([]);
            setPendingPlan(null);
            setShowPlanModal(false);
            setDiffPreviewOpen(false);
            setEditorStage('completed');
            setStageMessage('Patch applied.');
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages((prev) => [...prev, { role: 'agent', text: `Apply error: ${e.message || e}` }]);
        }
    };

    const handleApplySinglePatch = async (filePath: string) => {
        const patch = pendingPatches.find((p) => p.filePath === filePath);
        if (!patch) return;

        try {
            setEditorStage('applying');
            setStageMessage(`Applying ${filePath.split(/[\\/]/).pop() || filePath} to disk (approved)...`);

            if (patch.proposalId) {
                const response = await fetch(backendUrl('/api/copilot/apply-diff'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proposal_id: patch.proposalId, user_approved: true }),
                });
                if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
                editorStateRef.current.recordAppliedPatch(patch);
            } else {
                if (!rootPath) {
                    throw new Error(patch.isNewFile ? 'Cannot save new file to disk: no folder selected' : 'Cannot save manually edited file to disk: no folder selected');
                }
                await saveFileToBackend(patch.filePath, patch.patchedContent);
            }

            setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? { ...f, modified: false } : f)));
            setPendingPatches((prev) => prev.filter((p) => p.filePath !== filePath));
            setChangedFiles((prev) => {
                const next = new Set(prev);
                next.delete(filePath);
                return next;
            });
            setAiChangedLinesByFile((prev) => {
                const next = { ...prev };
                delete next[filePath];
                return next;
            });
            if (activeFile === filePath) clearAIDecorations();

            const remaining = pendingPatches.filter((p) => p.filePath !== filePath);
            if (remaining.length === 0) {
                setPendingPlan(null);
                setShowPlanModal(false);
                setDiffPreviewOpen(false);
                setEditorStage('completed');
                setStageMessage('All patches applied.');
            } else {
                setEditorStage('waiting_for_patch_approval');
                setStageMessage('Remaining patches pending approval...');
            }
        } catch (e: any) {
            setEditorStage('error');
            setStageMessage('');
            setAgentMessages((prev) => [...prev, { role: 'agent', text: `Apply error: ${e.message || e}` }]);
        }
    };

    return {
        handleApprovePlan,
        handleRejectPlan,
        handleRejectPatch,
        handleApplyPatchSet,
        handleApplySinglePatch,
    };
}
