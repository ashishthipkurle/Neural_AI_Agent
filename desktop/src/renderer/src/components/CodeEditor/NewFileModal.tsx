import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    FilePlus,
    FileText,
    Code2,
    X,
    Check,
    AlertCircle,
    Folder,
    Sparkles,
    ChevronDown
} from 'lucide-react';
import { SUPPORTED_LANGUAGES } from './LanguageSelectorModal';
import { getLanguageForFile } from '../../lib/languageMap';

export interface NewFileModalProps {
    isOpen: boolean;
    onClose: () => void;
    currentRootPath?: string | null;
    targetDir?: string | null;
    onCreateFile: (fileName: string, language: string, targetDir?: string | null) => Promise<void> | void;
}

const LANGUAGE_EXTENSIONS: Record<string, string> = {
    typescript: '.ts',
    typescriptreact: '.tsx',
    javascript: '.js',
    javascriptreact: '.jsx',
    c: '.c',
    cpp: '.cpp',
    csharp: '.cs',
    python: '.py',
    java: '.java',
    rust: '.rs',
    go: '.go',
    html: '.html',
    css: '.css',
    scss: '.scss',
    json: '.json',
    markdown: '.md',
    sql: '.sql',
    yaml: '.yaml',
    xml: '.xml',
    shell: '.sh',
    php: '.php',
    ruby: '.rb',
    plaintext: ''
};

export const NewFileModal: React.FC<NewFileModalProps> = ({
    isOpen,
    onClose,
    currentRootPath,
    targetDir,
    onCreateFile
}) => {
    const [fileName, setFileName] = useState('');
    const [selectedLanguage, setSelectedLanguage] = useState<string>('auto');
    const [error, setError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const inputRef = useRef<HTMLInputElement>(null);

    // Auto-detect language as user types filename
    const detectedLang = React.useMemo(() => {
        if (!fileName.trim()) return 'plaintext';
        return getLanguageForFile(fileName.trim());
    }, [fileName]);

    const effectiveLanguage = selectedLanguage === 'auto' ? detectedLang : selectedLanguage;

    const handleSelectLanguage = (langId: string) => {
        setSelectedLanguage(langId);
        if (langId === 'auto') return;

        const ext = LANGUAGE_EXTENSIONS[langId];
        if (ext !== undefined) {
            setFileName(prev => {
                const trimmed = prev.trim();
                if (!trimmed) return '';
                if (langId === 'plaintext') {
                    const lastDot = trimmed.lastIndexOf('.');
                    return lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
                }
                const lastDot = trimmed.lastIndexOf('.');
                if (lastDot > 0) {
                    return trimmed.slice(0, lastDot) + ext;
                }
                return trimmed + ext;
            });
        }
    };

    // Compute expected final file name
    const computedFinalName = React.useMemo(() => {
        const trimmed = fileName.trim();
        if (!trimmed) return '';
        if (selectedLanguage !== 'auto' && selectedLanguage !== 'plaintext') {
            const ext = LANGUAGE_EXTENSIONS[selectedLanguage];
            if (ext && !trimmed.includes('.')) {
                return `${trimmed}${ext}`;
            }
        }
        return trimmed;
    }, [fileName, selectedLanguage]);

    useEffect(() => {
        if (isOpen) {
            setFileName('');
            setSelectedLanguage('auto');
            setError(null);
            setIsSubmitting(false);
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [isOpen]);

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

    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        const trimmed = fileName.trim();
        if (!trimmed) {
            setError('Please enter a file name');
            inputRef.current?.focus();
            return;
        }

        // Check for illegal path characters
        if (/[\\:*?"<>|]/.test(trimmed)) {
            setError('File name cannot contain \\ : * ? " < > |');
            return;
        }

        let finalFileName = trimmed;
        // Auto-append language extension if user selected a language but didn't write an extension
        if (selectedLanguage !== 'auto' && selectedLanguage !== 'plaintext') {
            const ext = LANGUAGE_EXTENSIONS[selectedLanguage];
            if (ext && !finalFileName.includes('.')) {
                finalFileName = `${finalFileName}${ext}`;
            }
        }

        setError(null);
        setIsSubmitting(true);
        try {
            await onCreateFile(finalFileName, effectiveLanguage, targetDir || currentRootPath);
            onClose();
        } catch (err: any) {
            setError(err?.message || 'Failed to create file');
        } finally {
            setIsSubmitting(false);
        }
    };

    const destination = targetDir || currentRootPath || 'Scratch Workspace (In-Memory)';

    // Quick language selection chips
    const quickLangs = [
        { id: 'auto', name: 'Auto-detect' },
        { id: 'plaintext', name: 'Plain Text' },
        { id: 'typescript', name: 'TypeScript (.ts)' },
        { id: 'javascript', name: 'JavaScript (.js)' },
        { id: 'c', name: 'C (.c)' },
        { id: 'cpp', name: 'C++ (.cpp)' },
        { id: 'python', name: 'Python (.py)' },
        { id: 'html', name: 'HTML (.html)' },
        { id: 'css', name: 'CSS (.css)' },
        { id: 'json', name: 'JSON (.json)' },
        { id: 'markdown', name: 'Markdown (.md)' }
    ];

    const modal = (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/45 backdrop-blur-md p-4 animate-in fade-in duration-150">
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[500px] rounded-2xl bg-white dark:bg-[#161426] border border-[rgba(22,21,40,0.12)] dark:border-white/10 shadow-2xl overflow-hidden flex flex-col font-['Inter'] text-[#16151f] dark:text-[#f3f2f8] animate-in zoom-in-95 duration-150"
            >
                {/* 1. Header */}
                <div className="h-14 px-5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/10 flex items-center justify-between bg-white/70 dark:bg-[#1a182b]/70">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-[#5838d6] to-[#7c5cff] flex items-center justify-center text-white shadow-sm shadow-[#7c5cff]/30">
                            <FilePlus size={16} />
                        </div>
                        <div>
                            <h2 className="text-sm font-semibold tracking-tight">Create New File</h2>
                            <p className="text-[11px] text-[#6d6b80] dark:text-[#9e9cb2]">Choose file name, extension, and language syntax</p>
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

                    {/* File Name Field */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center justify-between">
                            <span>File Name</span>
                            <span className="text-[10px] font-normal text-[#8a879c]">e.g. script.py, index.html, notes</span>
                        </label>
                        <div className="relative">
                            <input
                                ref={inputRef}
                                type="text"
                                value={fileName}
                                onChange={(e) => {
                                    setFileName(e.target.value);
                                    if (error) setError(null);
                                }}
                                placeholder="index.html, server.py, or plain text notes"
                                className="w-full px-3 py-2.5 pr-24 rounded-xl text-xs bg-white dark:bg-[#1e1c31] border border-[rgba(22,21,40,0.14)] dark:border-white/10 text-[#16151f] dark:text-white focus:outline-none focus:border-[#5838d6] focus:ring-2 focus:ring-[#5838d6]/15 transition-all font-mono"
                            />
                            {/* Active Language Badge */}
                            <div className="absolute right-2 top-2 px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/10 text-[10px] font-medium text-[#5838d6] dark:text-[#a78bfa] font-mono pointer-events-none flex items-center gap-1">
                                <Code2 size={10} />
                                <span>{effectiveLanguage}</span>
                            </div>
                        </div>
                        <p className="text-[11px] text-[#8a879c] leading-relaxed">
                            Type an extension (like <code className="text-[#5838d6]">.ts</code>, <code className="text-[#5838d6]">.py</code>) or keep it extensionless for plain text.
                        </p>
                    </div>

                    {/* Language Syntax Selector */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center justify-between">
                            <span>Language Syntax</span>
                            <span className="text-[10px] text-[#8a879c]">Auto or manual override</span>
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                            {quickLangs.map((lang) => {
                                const isSelected = selectedLanguage === lang.id;
                                return (
                                    <button
                                        key={lang.id}
                                        type="button"
                                        onClick={() => setSelectedLanguage(lang.id)}
                                        className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                                            isSelected
                                                ? 'bg-[#5838d6] text-white shadow-xs'
                                                : 'bg-black/[0.03] dark:bg-white/5 hover:bg-black/[0.07] dark:hover:bg-white/10 text-[#6d6b80] dark:text-[#9e9cb2]'
                                        }`}
                                    >
                                        {lang.name}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* More Languages Dropdown */}
                    <div className="flex items-center gap-2 pt-1 text-xs">
                        <span className="text-[11px] text-[#8a879c] shrink-0">All languages:</span>
                        <div className="relative flex-1">
                            <select
                                value={selectedLanguage}
                                onChange={(e) => setSelectedLanguage(e.target.value)}
                                className="w-full text-xs py-1 pl-2.5 pr-6 rounded-lg bg-white dark:bg-[#1e1c31] border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[#16151f] dark:text-white focus:outline-none focus:border-[#5838d6] appearance-none cursor-pointer"
                            >
                                <option value="auto">Auto-detect (from extension)</option>
                                {SUPPORTED_LANGUAGES.map((l) => (
                                    <option key={l.id} value={l.id}>
                                        {l.name} ({l.ext})
                                    </option>
                                ))}
                            </select>
                            <ChevronDown size={12} className="absolute right-2 top-2 text-[#8a879c] pointer-events-none" />
                        </div>
                    </div>

                    {/* Destination Folder Preview */}
                    <div className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] border border-[rgba(22,21,40,0.06)] dark:border-white/5 flex items-center gap-2 text-[11px] font-mono text-[#6d6b80] dark:text-[#9e9cb2] overflow-hidden">
                        <Folder size={12} className="text-[#8a879c] shrink-0" />
                        <span className="text-[#8a879c] uppercase text-[9px] font-semibold shrink-0">Folder:</span>
                        <span className="truncate text-[#16151f] dark:text-[#f3f2f8]">{destination}</span>
                    </div>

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
                            disabled={isSubmitting || !fileName.trim()}
                            className="px-5 py-2 rounded-xl text-xs font-semibold text-white bg-[#5838d6] hover:bg-[#492bc4] active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-[#5838d6]/25 transition-all flex items-center gap-1.5"
                        >
                            <FilePlus size={14} />
                            <span>{isSubmitting ? 'Creating...' : 'Create File'}</span>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    return createPortal(modal, document.body);
};
