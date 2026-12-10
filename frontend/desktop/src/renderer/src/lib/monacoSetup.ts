import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

let monacoConfigured = false;

/**
 * Configures @monaco-editor/react to use the local monaco-editor bundle and
 * registers explicit Vite Web Worker constructors so `electron-vite dev`
 * and production builds never fail looking for optimized-dep worker chunks.
 */
export function ensureMonacoConfigured(): void {
    if (monacoConfigured) return;
    monacoConfigured = true;

    if (typeof self !== 'undefined') {
        (self as any).MonacoEnvironment = {
            getWorker(_moduleId: string, label: string) {
                if (label === 'json') return new JsonWorker();
                if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
                if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
                if (label === 'typescript' || label === 'javascript') return new TsWorker();
                return new EditorWorker();
            },
        };
    }

    loader.config({ monaco });
}
