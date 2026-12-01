import React, { useMemo, useState } from 'react';
import {
    Play,
    Plus,
    Trash2,
    Code2,
    FileText,
    Braces,
    Terminal,
    AlertCircle,
} from 'lucide-react';
import {
    parseNotebookJson,
    serializeNotebookJson,
    addNotebookCell,
    updateNotebookCellSource,
    updateNotebookCellType,
    deleteNotebookCell,
    recordNotebookCellOutput,
    extractOutputPreview,
    type NotebookCellType,
} from './notebookHelpers';

interface NotebookEditorProps {
    filePath: string;
    content: string;
    onChangeContent: (nextContent: string) => void;
    onSwitchToRawJson: () => void;
    onRunCellInTerminal?: (code: string, cellId: string) => Promise<string | void> | string | void;
}

export const NotebookEditor: React.FC<NotebookEditorProps> = ({
    filePath,
    content,
    onChangeContent,
    onSwitchToRawJson,
    onRunCellInTerminal,
}) => {
    const parsed = useMemo(() => parseNotebookJson(content), [content]);
    const [runningCellId, setRunningCellId] = useState<string | null>(null);
    const [execCounter, setExecCounter] = useState(1);

    if (!parsed.ok || !parsed.notebook) {
        return (
            <div className="h-full flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--ink-2)] gap-3">
                <AlertCircle size={20} className="text-rose-500" />
                <div className="font-semibold text-[var(--ink)]">Unable to parse notebook JSON</div>
                <div className="max-w-md font-mono text-[11px] text-rose-500">{parsed.error}</div>
                <button
                    type="button"
                    onClick={onSwitchToRawJson}
                    className="px-3 py-1.5 rounded-lg bg-[#5b46e8] text-white font-medium"
                >
                    Open Raw JSON Source
                </button>
            </div>
        );
    }

    const doc = parsed.notebook;

    const commitDoc = (nextDoc: typeof doc) => {
        onChangeContent(serializeNotebookJson(nextDoc));
    };

    const handleRunCell = async (cellId: string, sourceText: string) => {
        if (!sourceText.trim()) return;
        setRunningCellId(cellId);
        try {
            const output = await onRunCellInTerminal?.(sourceText, cellId);
            if (typeof output === 'string') {
                const count = execCounter;
                setExecCounter((c) => c + 1);
                commitDoc(recordNotebookCellOutput(doc, cellId, output, count));
            }
        } finally {
            setRunningCellId(null);
        }
    };

    return (
        <div className="h-full flex flex-col bg-[var(--bg)] text-[var(--ink)] overflow-hidden">
            <div className="h-10 px-4 border-b border-black/[0.08] dark:border-white/[0.08] flex items-center justify-between text-xs shrink-0 bg-white/50 dark:bg-white/[0.02]">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="font-semibold truncate">{filePath.split(/[\\/]/).pop()}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a792ff] text-[10px] font-mono">
                        nbformat v{doc.nbformat}.{doc.nbformat_minor} · {doc.cells.length} cells
                    </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => commitDoc(addNotebookCell(doc, 'code'))}
                        className="px-2.5 py-1 rounded-lg border border-black/[0.1] dark:border-white/10 hover:border-[#5b46e8] text-[11px] flex items-center gap-1"
                    >
                        <Plus size={11} />
                        <span>+ Code</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => commitDoc(addNotebookCell(doc, 'markdown'))}
                        className="px-2.5 py-1 rounded-lg border border-black/[0.1] dark:border-white/10 hover:border-[#5b46e8] text-[11px] flex items-center gap-1"
                    >
                        <Plus size={11} />
                        <span>+ Markdown</span>
                    </button>
                    <button
                        type="button"
                        onClick={onSwitchToRawJson}
                        className="px-2.5 py-1 rounded-lg border border-black/[0.1] dark:border-white/10 hover:border-[#5b46e8] text-[11px] flex items-center gap-1"
                    >
                        <Braces size={11} />
                        <span>Raw JSON</span>
                    </button>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
                {doc.cells.map((cell, idx) => {
                    const outText = extractOutputPreview(cell.outputs);
                    const isCode = cell.cell_type === 'code';
                    return (
                        <div
                            key={cell.id}
                            className="rounded-xl border border-black/[0.09] dark:border-white/[0.09] bg-white dark:bg-[#181724] overflow-hidden shadow-sm"
                        >
                            <div className="px-3 py-1.5 border-b border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between text-[11px] bg-black/[0.02] dark:bg-white/[0.02]">
                                <div className="flex items-center gap-2 font-mono text-[var(--ink-3)]">
                                    {isCode ? <Code2 size={12} className="text-[#5b46e8]" /> : <FileText size={12} />}
                                    <span>
                                        {isCode
                                            ? `In [${cell.execution_count ?? ' '}]:`
                                            : `Markdown #${idx + 1}`}
                                    </span>
                                    <select
                                        value={cell.cell_type}
                                        onChange={(e) =>
                                            commitDoc(
                                                updateNotebookCellType(
                                                    doc,
                                                    cell.id,
                                                    e.target.value as NotebookCellType
                                                )
                                            )
                                        }
                                        className="bg-transparent border border-black/[0.08] dark:border-white/10 rounded px-1.5 py-0.5 text-[10px] outline-none"
                                    >
                                        <option value="code">Code</option>
                                        <option value="markdown">Markdown</option>
                                        <option value="raw">Raw</option>
                                    </select>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    {isCode && onRunCellInTerminal && (
                                        <button
                                            type="button"
                                            disabled={runningCellId === cell.id}
                                            onClick={() => void handleRunCell(cell.id, cell.sourceText)}
                                            className="px-2 py-0.5 rounded bg-[#5b46e8] hover:bg-[#4936cc] text-white text-[10.5px] flex items-center gap-1 disabled:opacity-50"
                                        >
                                            <Play size={10} />
                                            <span>{runningCellId === cell.id ? 'Running...' : 'Run'}</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => commitDoc(addNotebookCell(doc, 'code', idx))}
                                        title="Insert code cell below"
                                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/10 text-[var(--ink-3)]"
                                    >
                                        <Plus size={12} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => commitDoc(deleteNotebookCell(doc, cell.id))}
                                        title="Delete cell"
                                        className="p-1 rounded hover:bg-rose-500/10 text-[var(--ink-3)] hover:text-rose-500"
                                    >
                                        <Trash2 size={12} />
                                    </button>
                                </div>
                            </div>
                            <textarea
                                rows={Math.max(2, Math.min(18, cell.sourceText.split('\n').length))}
                                value={cell.sourceText}
                                onChange={(e) =>
                                    commitDoc(updateNotebookCellSource(doc, cell.id, e.target.value))
                                }
                                placeholder={
                                    isCode
                                        ? '# Python code cell...'
                                        : '# Markdown notes...'
                                }
                                className={`w-full p-3 text-xs bg-transparent outline-none resize-y ${
                                    isCode ? 'font-mono' : 'font-sans'
                                }`}
                            />
                            {outText && (
                                <div className="px-3 py-2 border-t border-black/[0.06] dark:border-white/[0.06] bg-black/[0.025] dark:bg-black/25 text-[11px] font-mono whitespace-pre-wrap text-[var(--ink-2)] flex items-start gap-2">
                                    <Terminal size={12} className="mt-0.5 text-[#5b46e8] shrink-0" />
                                    <span className="min-w-0 break-words">{outText}</span>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
