/**
 * IPC handlers for LSP operations.
 * Bridges the renderer process to the LspManager singleton.
 */
import { IpcMain, BrowserWindow } from 'electron';
import { lspManager } from '../lsp/LspManager';

export function registerLspHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    lspManager.setMainWindow(mainWindow);

    lspManager.on('log', (msg: string) => {
        console.log(msg);
    });

    // Status
    ipcMain.handle('lsp:status', () => {
        return lspManager.getStatus();
    });

    // Open document
    ipcMain.handle('lsp:didOpen', async (_event, params: {
        rootPath: string;
        filePath: string;
        languageId: string;
        version: number;
        text: string;
    }) => {
        await lspManager.didOpen(params.rootPath, params.filePath, params.languageId, params.version, params.text);
        return { ok: true };
    });

    // Change document
    ipcMain.handle('lsp:didChange', (_event, params: {
        rootPath: string;
        filePath: string;
        version: number;
        text: string;
    }) => {
        lspManager.didChange(params.rootPath, params.filePath, params.version, params.text);
        return { ok: true };
    });

    // Close document
    ipcMain.handle('lsp:didClose', (_event, params: {
        rootPath: string;
        filePath: string;
    }) => {
        lspManager.didClose(params.rootPath, params.filePath);
        return { ok: true };
    });

    // Completion
    ipcMain.handle('lsp:completion', async (_event, params: {
        rootPath: string;
        filePath: string;
        line: number;
        character: number;
    }) => {
        return await lspManager.completion(params.rootPath, params.filePath, params.line, params.character);
    });

    // Hover
    ipcMain.handle('lsp:hover', async (_event, params: {
        rootPath: string;
        filePath: string;
        line: number;
        character: number;
    }) => {
        return await lspManager.hover(params.rootPath, params.filePath, params.line, params.character);
    });

    // Go to Definition
    ipcMain.handle('lsp:definition', async (_event, params: {
        rootPath: string;
        filePath: string;
        line: number;
        character: number;
    }) => {
        return await lspManager.definition(params.rootPath, params.filePath, params.line, params.character);
    });

    // Find References
    ipcMain.handle('lsp:references', async (_event, params: {
        rootPath: string;
        filePath: string;
        line: number;
        character: number;
    }) => {
        return await lspManager.references(params.rootPath, params.filePath, params.line, params.character);
    });

    // Signature Help
    ipcMain.handle('lsp:signatureHelp', async (_event, params: {
        rootPath: string;
        filePath: string;
        line: number;
        character: number;
    }) => {
        return await lspManager.signatureHelp(params.rootPath, params.filePath, params.line, params.character);
    });

    // Document Symbols
    ipcMain.handle('lsp:documentSymbol', async (_event, params: {
        rootPath: string;
        filePath: string;
    }) => {
        return await lspManager.documentSymbol(params.rootPath, params.filePath);
    });

    // Code Actions
    ipcMain.handle('lsp:codeAction', async (_event, params: {
        rootPath: string;
        filePath: string;
        range: { start: { line: number; character: number }; end: { line: number; character: number } };
        diagnostics: any[];
    }) => {
        return await lspManager.codeAction(params.rootPath, params.filePath, params.range, params.diagnostics);
    });

    // Get cached diagnostics for a file
    ipcMain.handle('lsp:getDiagnostics', (_event, params: {
        rootPath: string;
        filePath: string;
    }) => {
        return lspManager.getDiagnosticsForFile(params.rootPath, params.filePath);
    });

    // Get all diagnostics for a workspace
    ipcMain.handle('lsp:getAllDiagnostics', (_event, params: {
        rootPath: string;
    }) => {
        return lspManager.getAllDiagnostics(params.rootPath);
    });

    // Stop servers for a workspace root
    ipcMain.handle('lsp:stopForRoot', (_event, rootPath: string) => {
        lspManager.stopForRoot(rootPath);
        return { ok: true };
    });
}

export function stopAllLspServers(): void {
    lspManager.stopAll();
}
