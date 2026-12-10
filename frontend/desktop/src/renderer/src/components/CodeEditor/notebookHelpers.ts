/**
 * Phase L3 — Pure Jupyter Notebook (.ipynb nbformat v4) parser, editor state helpers, and serializer.
 */

export type NotebookCellType = 'code' | 'markdown' | 'raw';

export interface NotebookOutputItem {
    output_type?: string;
    name?: string;
    text?: string | string[];
    data?: Record<string, unknown>;
    ename?: string;
    evalue?: string;
    traceback?: string[];
}

export interface NotebookCellModel {
    id: string;
    cell_type: NotebookCellType;
    sourceText: string;
    execution_count: number | null;
    outputs: NotebookOutputItem[];
    metadata: Record<string, unknown>;
}

export interface NotebookDocumentModel {
    nbformat: number;
    nbformat_minor: number;
    metadata: Record<string, unknown>;
    cells: NotebookCellModel[];
}

function normalizeSourceToString(source: unknown): string {
    if (Array.isArray(source)) {
        return source.map((s) => String(s)).join('');
    }
    return typeof source === 'string' ? source : '';
}

function splitStringToIpynbLines(text: string): string[] {
    if (!text) return [];
    const lines = text.split('\n');
    return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line));
}

export function extractOutputPreview(outputs: NotebookOutputItem[]): string {
    if (!Array.isArray(outputs) || outputs.length === 0) return '';
    const chunks: string[] = [];
    for (const out of outputs) {
        if (!out || typeof out !== 'object') continue;
        if (out.text !== undefined) {
            chunks.push(normalizeSourceToString(out.text));
        } else if (out.data && typeof out.data['text/plain'] !== 'undefined') {
            chunks.push(normalizeSourceToString(out.data['text/plain']));
        } else if (out.ename || out.evalue) {
            chunks.push(`${out.ename || 'Error'}: ${out.evalue || ''}`);
        }
    }
    return chunks.join('\n').trim();
}

export function parseNotebookJson(rawText: string): {
    ok: boolean;
    notebook?: NotebookDocumentModel;
    error?: string;
} {
    try {
        const trimmed = String(rawText || '').trim();
        const parsed = trimmed
            ? JSON.parse(trimmed)
            : { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] };
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cells)) {
            return { ok: false, error: 'Notebook JSON must contain a top-level "cells" array.' };
        }
        const cells: NotebookCellModel[] = parsed.cells.map((c: any, idx: number) => {
            const rawType = String(c?.cell_type || 'code');
            const cell_type: NotebookCellType =
                rawType === 'markdown' || rawType === 'raw' ? rawType : 'code';
            return {
                id: typeof c?.id === 'string' && c.id ? c.id : `cell-${idx + 1}`,
                cell_type,
                sourceText: normalizeSourceToString(c?.source),
                execution_count:
                    typeof c?.execution_count === 'number' ? c.execution_count : null,
                outputs: Array.isArray(c?.outputs) ? c.outputs : [],
                metadata: c?.metadata && typeof c.metadata === 'object' ? c.metadata : {},
            };
        });
        return {
            ok: true,
            notebook: {
                nbformat: typeof parsed.nbformat === 'number' ? parsed.nbformat : 4,
                nbformat_minor: typeof parsed.nbformat_minor === 'number' ? parsed.nbformat_minor : 5,
                metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {},
                cells,
            },
        };
    } catch (err: any) {
        return { ok: false, error: err?.message || 'Failed to parse .ipynb JSON' };
    }
}

export function serializeNotebookJson(doc: NotebookDocumentModel): string {
    const out = {
        nbformat: doc.nbformat || 4,
        nbformat_minor: doc.nbformat_minor ?? 5,
        metadata: doc.metadata || {},
        cells: doc.cells.map((c) => {
            const base: Record<string, unknown> = {
                id: c.id,
                cell_type: c.cell_type,
                metadata: c.metadata || {},
                source: splitStringToIpynbLines(c.sourceText),
            };
            if (c.cell_type === 'code') {
                base.execution_count = c.execution_count;
                base.outputs = c.outputs || [];
            }
            return base;
        }),
    };
    return JSON.stringify(out, null, 2) + '\n';
}

export function addNotebookCell(
    doc: NotebookDocumentModel,
    cellType: NotebookCellType,
    insertAfterIndex?: number
): NotebookDocumentModel {
    const newCell: NotebookCellModel = {
        id: `cell-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        cell_type: cellType,
        sourceText: '',
        execution_count: null,
        outputs: [],
        metadata: {},
    };
    const nextCells = [...doc.cells];
    const targetIdx =
        typeof insertAfterIndex === 'number' && insertAfterIndex >= 0
            ? Math.min(nextCells.length, insertAfterIndex + 1)
            : nextCells.length;
    nextCells.splice(targetIdx, 0, newCell);
    return { ...doc, cells: nextCells };
}

export function updateNotebookCellSource(
    doc: NotebookDocumentModel,
    cellId: string,
    sourceText: string
): NotebookDocumentModel {
    return {
        ...doc,
        cells: doc.cells.map((c) => (c.id === cellId ? { ...c, sourceText } : c)),
    };
}

export function updateNotebookCellType(
    doc: NotebookDocumentModel,
    cellId: string,
    nextType: NotebookCellType
): NotebookDocumentModel {
    return {
        ...doc,
        cells: doc.cells.map((c) =>
            c.id === cellId
                ? {
                      ...c,
                      cell_type: nextType,
                      outputs: nextType === 'code' ? c.outputs : [],
                      execution_count: nextType === 'code' ? c.execution_count : null,
                  }
                : c
        ),
    };
}

export function deleteNotebookCell(doc: NotebookDocumentModel, cellId: string): NotebookDocumentModel {
    return {
        ...doc,
        cells: doc.cells.filter((c) => c.id !== cellId),
    };
}

export function recordNotebookCellOutput(
    doc: NotebookDocumentModel,
    cellId: string,
    outputText: string,
    executionCount: number
): NotebookDocumentModel {
    return {
        ...doc,
        cells: doc.cells.map((c) =>
            c.id === cellId
                ? {
                      ...c,
                      execution_count: executionCount,
                      outputs: [
                          {
                              output_type: 'stream',
                              name: 'stdout',
                              text: splitStringToIpynbLines(outputText),
                          },
                      ],
                  }
                : c
        ),
    };
}
