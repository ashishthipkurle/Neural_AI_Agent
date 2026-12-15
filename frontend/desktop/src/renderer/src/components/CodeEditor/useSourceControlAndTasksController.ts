import React, { useCallback, useEffect } from 'react';
import type { DetectedTask } from '../../types/electron';
import type { OutputLogItem } from './TerminalPanel';
import type { OpenFile } from './sessionPersistence';
import { getLanguageForFile } from '../../lib/languageMap';
import { api } from '../../lib/api';

export interface SourceControlAndTasksControllerDeps {
    rootPath: string | null;
    rootPathRef: React.MutableRefObject<string | null>;
    setGitBranch: React.Dispatch<React.SetStateAction<string>>;
    setGitSyncCounts: React.Dispatch<React.SetStateAction<{ ahead: number; behind: number }>>;
    setIsGitDirty: React.Dispatch<React.SetStateAction<boolean>>;
    setGitChangeCount: React.Dispatch<React.SetStateAction<number>>;
    setGitFileStatuses: React.Dispatch<React.SetStateAction<Record<string, 'A' | 'M' | 'U'>>>;
    setGitDiffFiles: React.Dispatch<React.SetStateAction<string[]>>;
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    setDetectedTasks: React.Dispatch<React.SetStateAction<DetectedTask[]>>;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setOutputLogs: React.Dispatch<React.SetStateAction<OutputLogItem[]>>;
    handleOpenSearchMatch: (filePath: string, line: number, column?: number) => Promise<void>;
}

export function useSourceControlAndTasksController({
    rootPath,
    rootPathRef,
    setGitBranch,
    setGitSyncCounts,
    setIsGitDirty,
    setGitChangeCount,
    setGitFileStatuses,
    setGitDiffFiles,
    setOpenFiles,
    setActiveFile,
    setDetectedTasks,
    setTerminalOpen,
    setOutputLogs,
    handleOpenSearchMatch,
}: SourceControlAndTasksControllerDeps) {
    const clearGitState = useCallback(() => {
        setGitBranch('');
        setGitSyncCounts({ ahead: 0, behind: 0 });
        setGitChangeCount(0);
        setIsGitDirty(false);
        setGitFileStatuses({});
        setGitDiffFiles([]);
    }, [setGitBranch, setGitSyncCounts, setGitChangeCount, setIsGitDirty, setGitFileStatuses, setGitDiffFiles]);

    const refreshGitStatus = useCallback(async (targetPath?: string) => {
        const pathToCheck = targetPath || rootPathRef.current || rootPath;
        if (!pathToCheck || !api?.git?.status) {
            clearGitState();
            return;
        }
        try {
            const res = await api.git.status(pathToCheck);
            if (!res?.isRepo) {
                clearGitState();
                return;
            }
            setGitBranch(res.branch || 'main');
            setGitSyncCounts({ ahead: res.ahead || 0, behind: res.behind || 0 });
            const totalChanges = (res.staged?.length || 0) + (res.unstaged?.length || 0) + (res.untracked?.length || 0);
            setGitChangeCount(totalChanges);
            setIsGitDirty(totalChanges > 0);
            const diffList = Array.from(
                new Set(
                    [
                        ...(res.staged || []).map((f) => f.path),
                        ...(res.unstaged || []).map((f) => f.path),
                    ].filter(Boolean)
                )
            );
            setGitDiffFiles(diffList);

            const baseKey = pathToCheck.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
            const mapKey = (rel: string) => {
                const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
                return `${baseKey}/${clean}`;
            };
            const nextStatuses: Record<string, 'A' | 'M' | 'U'> = {};
            for (const item of res.untracked || []) {
                if (item?.path) nextStatuses[mapKey(item.path)] = 'U';
            }
            for (const item of res.staged || []) {
                if (item?.path) nextStatuses[mapKey(item.path)] = item.status === 'A' ? 'A' : 'M';
            }
            for (const item of res.unstaged || []) {
                if (item?.path) nextStatuses[mapKey(item.path)] = item.status === 'A' ? 'A' : 'M';
            }
            setGitFileStatuses(nextStatuses);
        } catch (err) {
            console.error('Failed to update git status in CodeEditorView:', err);
            clearGitState();
        }
    }, [rootPath, rootPathRef, clearGitState, setGitBranch, setGitSyncCounts, setGitChangeCount, setIsGitDirty, setGitDiffFiles, setGitFileStatuses]);

    const handleBranchChange = useCallback((b: string) => {
        setGitBranch((prev) => (prev === b ? prev : b));
        if (b) {
            void refreshGitStatus();
        }
    }, [refreshGitStatus, setGitBranch]);

    const handleInitGit = useCallback(async () => {
        if (!rootPath || !api?.git?.init) return;
        try {
            const res = await api.git.init(rootPath);
            if (res?.success) {
                setGitBranch(res.branch || 'master');
                void refreshGitStatus();
            }
        } catch (err) {
            console.error('Failed to init git repository:', err);
        }
    }, [rootPath, setGitBranch, refreshGitStatus]);

    useEffect(() => {
        void refreshGitStatus();
    }, [refreshGitStatus]);

    const handleOpenDiff = useCallback(async (filePath: string, staged: boolean, repoRoot?: string) => {
        const effectiveRoot = repoRoot || rootPath;
        if (!effectiveRoot || !api?.git?.diff) return;
        try {
            const diffData = await api.git.diff({ rootPath: effectiveRoot, filePath, staged });
            if (!diffData) return;
            const sep = effectiveRoot.includes('\\') ? '\\' : '/';
            const absPath =
                /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('/')
                    ? filePath
                    : `${effectiveRoot.replace(/[\\/]+$/, '')}${sep}${filePath.replace(/\\/g, sep).replace(/^[\\/]+/, '')}`;
            const diffTabPath = `diff://${absPath}?staged=${staged}`;
            const name = `Diff: ${filePath.split(/[\\/]/).pop()}${staged ? ' (staged)' : ''}`;

            setOpenFiles((prev) => {
                const existing = prev.find((f) => f.path === diffTabPath);
                if (existing) {
                    return prev.map((f) =>
                        f.path === diffTabPath
                            ? {
                                  ...f,
                                  diffOriginal: diffData.original,
                                  diffModified: diffData.modified,
                              }
                            : f
                    );
                }
                return [
                    ...prev,
                    {
                        path: diffTabPath,
                        name,
                        content: diffData.diff,
                        language: getLanguageForFile(filePath),
                        modified: false,
                        isDiff: true,
                        diffOriginal: diffData.original,
                        diffModified: diffData.modified,
                        diffStaged: staged,
                    },
                ];
            });
            setActiveFile(diffTabPath);
        } catch (err) {
            console.error('Failed to open git diff:', err);
        }
    }, [rootPath, setOpenFiles, setActiveFile]);

    const handleOpenSourceControlFile = useCallback(async (filePath: string, repoRoot?: string) => {
        const effectiveRoot = repoRoot || rootPath;
        const isAbs = /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('/');
        const resolvedPath =
            isAbs || !effectiveRoot
                ? filePath
                : `${effectiveRoot.replace(/[\\/]+$/, '')}${effectiveRoot.includes('\\') ? '\\' : '/'}${filePath.replace(/\//g, effectiveRoot.includes('\\') ? '\\' : '/').replace(/^[\\/]+/, '')}`;
        await handleOpenSearchMatch(resolvedPath, 1);
    }, [rootPath, handleOpenSearchMatch]);

    const refreshTasks = useCallback(async () => {
        if (!rootPath || !api?.tasks?.detect) return;
        try {
            const list = await api.tasks.detect(rootPath);
            setDetectedTasks(Array.isArray(list) ? list : []);
        } catch (err) {
            console.error('Failed to detect tasks:', err);
        }
    }, [rootPath, setDetectedTasks]);

    useEffect(() => {
        void refreshTasks();
    }, [refreshTasks]);

    const handleRunTask = useCallback((task: DetectedTask) => {
        setTerminalOpen(true);
        const logItem: OutputLogItem = {
            id: Date.now().toString(),
            channel: 'tasks',
            text: `[Task] Starting "${task.name}": ${task.command}`,
            timestamp: Date.now(),
        };
        setOutputLogs((prev) => [...prev, logItem]);

        const activeTabs = localStorage.getItem('terminal-tabs');
        if (activeTabs) {
            try {
                const parsed = JSON.parse(activeTabs);
                if (parsed.length > 0) {
                    api.terminal.input({ id: parsed[0].id, data: `${task.command}\r\n` });
                    return;
                }
            } catch {
                // Fallback to system command runner
            }
        }
        if (window.electronAPI?.system?.runCommand) {
            window.electronAPI.system.runCommand(task.command);
        }
    }, [setTerminalOpen, setOutputLogs]);

    return {
        refreshGitStatus,
        handleBranchChange,
        handleInitGit,
        handleOpenDiff,
        handleOpenSourceControlFile,
        refreshTasks,
        handleRunTask,
    };
}
