import * as monaco from 'monaco-editor';
import {
    createDebouncedFimController,
    createDefaultDaemonFimFetcher,
} from './inlineCompletionEngine';

export interface InlineCompletionProviderOptions {
    getFilePath?: () => string | null;
    getModelName?: () => string | null;
    debounceMs?: number;
}

export function registerInlineCompletionProvider(
    _editor: monaco.editor.IStandaloneCodeEditor,
    options?: InlineCompletionProviderOptions
) {
    const controller = createDebouncedFimController({
        debounceMs: options?.debounceMs ?? 220,
        fetcher: createDefaultDaemonFimFetcher('http://localhost:8000/api/copilot/suggest'),
    });

    const provider = monaco.languages.registerInlineCompletionsProvider('*', {
        provideInlineCompletions: async (model, position, _context, token) => {
            try {
                if (token?.isCancellationRequested) return { items: [] };

                const text = await controller.requestCompletion(
                    {
                        filePath: options?.getFilePath?.() || model.uri?.fsPath || model.uri?.path || null,
                        fileContent: model.getValue(),
                        cursorLine: position.lineNumber,
                        cursorColumn: position.column,
                        language: model.getLanguageId(),
                        modelName: options?.getModelName?.() || null,
                    },
                    token
                );

                if (token?.isCancellationRequested || !text) {
                    return { items: [] };
                }

                return {
                    items: [
                        {
                            insertText: text,
                            range: new monaco.Range(
                                position.lineNumber,
                                position.column,
                                position.lineNumber,
                                position.column
                            ),
                        },
                    ],
                };
            } catch {
                return { items: [] };
            }
        },
        disposeInlineCompletions: () => {
            controller.cancelPending();
        },
    });

    return {
        dispose: () => {
            controller.cancelPending();
            provider.dispose();
        },
    };
}
