import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    FolderPlus,
    FolderOpen,
    HardDrive,
    Sparkles,
    X,
    Check,
    AlertCircle,
    GitBranch,
    FileText
} from 'lucide-react';

export interface NewProjectConfig {
    name: string;
    location: string;
    isDisk: boolean;
    initReadme: boolean;
    initGit: boolean;
}

interface NewProjectModalProps {
    isOpen: boolean;
    onClose: () => void;
    defaultLocation?: string;
    onCreateProject: (config: NewProjectConfig) => Promise<void> | void;
}

export const NewProjectModal: React.FC<NewProjectModalProps> = ({
    isOpen,
    onClose,
    defaultLocation = 'D:\\All Projects',
    onCreateProject
}) => {
    const [projectName, setProjectName] = useState('');
    const [projectLocation, setProjectLocation] = useState(defaultLocation);
    const [workspaceType, setWorkspaceType] = useState<'disk' | 'scratch'>('disk');
    const [initReadme, setInitReadme] = useState(true);
    const [initGit, setInitGit] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const nameInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (isOpen) {
            setProjectName('');
            setProjectLocation(defaultLocation || 'D:\\All Projects');
            setWorkspaceType('disk');
            setInitReadme(true);
            setInitGit(false);
            setError(null);
            setIsSubmitting(false);
            setTimeout(() => nameInputRef.current?.focus(), 50);
        }
    }, [isOpen, defaultLocation]);

    // Close on Escape key
    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const handleBrowseFolder = async () => {
        try {
            if (window.electronAPI?.fs?.openFolder) {
                const picked = await window.electronAPI.fs.openFolder();
                if (picked) {
                    setProjectLocation(picked);
                }
            } else {
                // @ts-ignore
                if (window.showDirectoryPicker) {
                    // @ts-ignore
                    const handle = await window.showDirectoryPicker();
                    if (handle?.name) {
                        setProjectLocation(`D:\\All Projects\\${handle.name}`);
                    }
                }
            }
        } catch (err) {
            console.warn('[browse] Directory picker cancelled or failed:', err);
        }
    };

    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        const trimmedName = projectName.trim();
        if (!trimmedName) {
            setError('Please enter a project name');
            nameInputRef.current?.focus();
            return;
        }

        // Check for invalid directory characters
        if (/[\\/:*?"<>|]/.test(trimmedName)) {
            setError('Project name cannot contain \\ / : * ? " < > |');
            return;
        }

        if (workspaceType === 'disk' && !projectLocation.trim()) {
            setError('Please choose a storage location on disk');
            return;
        }

        setError(null);
        setIsSubmitting(true);
        try {
            await onCreateProject({
                name: trimmedName,
                location: projectLocation.trim(),
                isDisk: workspaceType === 'disk',
                initReadme,
                initGit
            });
            onClose();
        } catch (err: any) {
            setError(err?.message || 'Failed to create project');
        } finally {
            setIsSubmitting(false);
        }
    };

    const sep = projectLocation.includes('/') ? '/' : '\\';
    const targetPathPreview = projectName.trim()
        ? `${projectLocation.replace(/[\\/]+$/, '')}${sep}${projectName.trim()}`
        : `${projectLocation}${sep}...`;

    const modal = (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/45 backdrop-blur-md p-4 animate-in fade-in duration-150">
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[540px] rounded-2xl bg-white dark:bg-[#161426] border border-[rgba(22,21,40,0.12)] dark:border-white/10 shadow-2xl overflow-hidden flex flex-col font-['Inter'] text-[#16151f] dark:text-[#f3f2f8] animate-in zoom-in-95 duration-150"
            >
                {/* 1. Header */}
                <div className="h-14 px-5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/10 flex items-center justify-between bg-white/70 dark:bg-[#1a182b]/70">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-[#5838d6] to-[#7c5cff] flex items-center justify-center text-white shadow-sm shadow-[#7c5cff]/30">
                            <FolderPlus size={16} />
                        </div>
                        <div>
                            <h2 className="text-sm font-semibold tracking-tight">Create New Project</h2>
                            <p className="text-[11px] text-[#6d6b80] dark:text-[#9e9cb2]">Set name, storage destination, and workspace options</p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-[#8a879c] hover:text-[#16151f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                        title="Cancel (Esc)"
                    >
                        <X size={16} />
                    </button>
                </div>

                {/* 2. Form Body */}
                <form onSubmit={handleSubmit} className="p-5 space-y-4">
                    {/* Error Banner */}
                    {error && (
                        <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2 animate-in fade-in">
                            <AlertCircle size={14} className="shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    {/* Project Name Field */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center justify-between">
                            <span>Project Name</span>
                            <span className="text-[10px] font-normal text-[#8a879c]">Required</span>
                        </label>
                        <input
                            ref={nameInputRef}
                            type="text"
                            value={projectName}
                            onChange={(e) => {
                                setProjectName(e.target.value);
                                if (error) setError(null);
                            }}
                            placeholder="e.g. my-app, api-server, portfolio"
                            className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#1e1c31] border border-[rgba(22,21,40,0.14)] dark:border-white/10 text-[#16151f] dark:text-white focus:outline-none focus:border-[#5838d6] focus:ring-2 focus:ring-[#5838d6]/15 transition-all font-mono"
                        />
                    </div>

                    {/* Workspace Type Selector */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            Workspace Type
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            <div
                                onClick={() => setWorkspaceType('disk')}
                                className={`p-3 rounded-xl border cursor-pointer transition-all flex flex-col gap-1 ${
                                    workspaceType === 'disk'
                                        ? 'bg-[#5838d6]/10 dark:bg-[#5838d6]/15 border-[#5838d6] shadow-xs'
                                        : 'bg-black/[0.02] dark:bg-white/[0.03] border-[rgba(22,21,40,0.08)] dark:border-white/10 hover:border-black/20'
                                }`}
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                                        <HardDrive size={13} className="text-[#5838d6] dark:text-[#a78bfa]" />
                                        <span>Folder on Disk</span>
                                    </div>
                                    {workspaceType === 'disk' && <Check size={13} className="text-[#5838d6] dark:text-[#a78bfa]" />}
                                </div>
                                <p className="text-[10px] text-[#6d6b80] dark:text-[#9e9cb2] leading-relaxed">
                                    Persistent directory with real file tree and Git tracking.
                                </p>
                            </div>

                            <div
                                onClick={() => setWorkspaceType('scratch')}
                                className={`p-3 rounded-xl border cursor-pointer transition-all flex flex-col gap-1 ${
                                    workspaceType === 'scratch'
                                        ? 'bg-[#5838d6]/10 dark:bg-[#5838d6]/15 border-[#5838d6] shadow-xs'
                                        : 'bg-black/[0.02] dark:bg-white/[0.03] border-[rgba(22,21,40,0.08)] dark:border-white/10 hover:border-black/20'
                                }`}
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                                        <Sparkles size={13} className="text-[#f59e0b]" />
                                        <span>Scratch Pad</span>
                                    </div>
                                    {workspaceType === 'scratch' && <Check size={13} className="text-[#5838d6] dark:text-[#a78bfa]" />}
                                </div>
                                <p className="text-[10px] text-[#6d6b80] dark:text-[#9e9cb2] leading-relaxed">
                                    In-memory tab without creating a folder on disk.
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Location Field (When Disk Workspace) */}
                    {workspaceType === 'disk' && (
                        <div className="space-y-2 pt-1 border-t border-[rgba(22,21,40,0.06)] dark:border-white/5">
                            <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center justify-between">
                                <span>Storage Location</span>
                                <span className="text-[10px] font-normal text-[#8a879c]">Parent Directory</span>
                            </label>
                            <div className="flex items-center gap-2">
                                <input
                                    type="text"
                                    value={projectLocation}
                                    onChange={(e) => setProjectLocation(e.target.value)}
                                    placeholder="D:\All Projects"
                                    className="flex-1 px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#1e1c31] border border-[rgba(22,21,40,0.14)] dark:border-white/10 text-[#16151f] dark:text-white focus:outline-none focus:border-[#5838d6] transition-all font-mono"
                                />
                                <button
                                    type="button"
                                    onClick={handleBrowseFolder}
                                    className="px-3 py-2 rounded-xl bg-black/[0.04] dark:bg-white/10 hover:bg-black/[0.08] dark:hover:bg-white/15 text-xs font-medium text-[#16151f] dark:text-white transition-all flex items-center gap-1.5 shrink-0"
                                    title="Choose location on your computer"
                                >
                                    <FolderOpen size={13} />
                                    <span>Browse...</span>
                                </button>
                            </div>

                            {/* Target Path Preview */}
                            <div className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] border border-[rgba(22,21,40,0.06)] dark:border-white/5 flex items-center gap-2 text-[11px] font-mono text-[#6d6b80] dark:text-[#9e9cb2] overflow-hidden">
                                <span className="text-[#8a879c] uppercase text-[9px] font-semibold shrink-0">Path:</span>
                                <span className="truncate text-[#16151f] dark:text-[#f3f2f8]">{targetPathPreview}</span>
                            </div>

                            {/* Additional Options */}
                            <div className="flex items-center gap-4 pt-1 text-xs text-[#6d6b80] dark:text-[#9e9cb2]">
                                <label className="flex items-center gap-2 cursor-pointer hover:text-[#16151f] dark:hover:text-white transition-colors">
                                    <input
                                        type="checkbox"
                                        checked={initReadme}
                                        onChange={(e) => setInitReadme(e.target.checked)}
                                        className="rounded text-[#5838d6] focus:ring-0"
                                    />
                                    <FileText size={12} className="text-[#5838d6]" />
                                    <span>Create README.md</span>
                                </label>

                                <label className="flex items-center gap-2 cursor-pointer hover:text-[#16151f] dark:hover:text-white transition-colors">
                                    <input
                                        type="checkbox"
                                        checked={initGit}
                                        onChange={(e) => setInitGit(e.target.checked)}
                                        className="rounded text-[#5838d6] focus:ring-0"
                                    />
                                    <GitBranch size={12} className="text-[#0f9d74]" />
                                    <span>Initialize Git</span>
                                </label>
                            </div>
                        </div>
                    )}

                    {/* 3. Footer */}
                    <div className="pt-3 border-t border-[rgba(22,21,40,0.06)] dark:border-white/5 flex items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-xl text-xs font-medium text-[#6d6b80] dark:text-[#9e9cb2] hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isSubmitting || !projectName.trim()}
                            className="px-5 py-2 rounded-xl text-xs font-semibold text-white bg-[#5838d6] hover:bg-[#492bc4] active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-[#5838d6]/25 transition-all flex items-center gap-1.5"
                        >
                            <FolderPlus size={14} />
                            <span>{isSubmitting ? 'Creating...' : 'Create Project'}</span>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    return createPortal(modal, document.body);
};
