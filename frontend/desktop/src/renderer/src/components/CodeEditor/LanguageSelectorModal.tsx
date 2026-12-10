import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Search, Code2, Check, X } from 'lucide-react';

export const SUPPORTED_LANGUAGES = [
    { id: 'typescript', name: 'TypeScript', ext: '.ts, .tsx' },
    { id: 'javascript', name: 'JavaScript', ext: '.js, .jsx, .mjs' },
    { id: 'python', name: 'Python', ext: '.py' },
    { id: 'html', name: 'HTML', ext: '.html, .htm' },
    { id: 'css', name: 'CSS', ext: '.css' },
    { id: 'scss', name: 'SCSS', ext: '.scss' },
    { id: 'json', name: 'JSON', ext: '.json' },
    { id: 'markdown', name: 'Markdown', ext: '.md' },
    { id: 'rust', name: 'Rust', ext: '.rs' },
    { id: 'go', name: 'Go', ext: '.go' },
    { id: 'sql', name: 'SQL', ext: '.sql' },
    { id: 'shell', name: 'Shell / Bash', ext: '.sh, .bash' },
    { id: 'yaml', name: 'YAML', ext: '.yaml, .yml' },
    { id: 'cpp', name: 'C++', ext: '.cpp, .cc, .h' },
    { id: 'c', name: 'C', ext: '.c, .h' },
    { id: 'csharp', name: 'C#', ext: '.cs' },
    { id: 'java', name: 'Java', ext: '.java' },
    { id: 'php', name: 'PHP', ext: '.php' },
    { id: 'xml', name: 'XML', ext: '.xml' },
    { id: 'plaintext', name: 'Plain Text', ext: '.txt' }
];

interface LanguageSelectorModalProps {
    isOpen: boolean;
    currentLanguage: string;
    onSelectLanguage: (langId: string) => void;
    onClose: () => void;
}

export const LanguageSelectorModal: React.FC<LanguageSelectorModalProps> = ({
    isOpen,
    currentLanguage,
    onSelectLanguage,
    onClose
}) => {
    const [search, setSearch] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (isOpen) {
            setSearch('');
            setTimeout(() => inputRef.current?.focus(), 30);
        }
    }, [isOpen]);

    if (!isOpen) return null;

    const filtered = SUPPORTED_LANGUAGES.filter(
        (l) =>
            l.name.toLowerCase().includes(search.toLowerCase()) ||
            l.id.toLowerCase().includes(search.toLowerCase()) ||
            l.ext.toLowerCase().includes(search.toLowerCase())
    );

    const modal = (
        <div
            onClick={onClose}
            className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-start justify-center pt-[15vh] p-4 animate-in fade-in duration-150"
        >
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[420px] rounded-2xl bg-white/95 dark:bg-[#1a1829]/95 backdrop-blur-2xl border border-[rgba(22,21,40,0.14)] dark:border-[rgba(255,255,255,0.14)] shadow-2xl overflow-hidden flex flex-col max-h-[380px] animate-in zoom-in-95 duration-150"
            >
                {/* Search Bar */}
                <div className="h-11 px-3 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center gap-2">
                    <Search size={16} className="text-[#8a879c]" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Select Language Mode…"
                        className="flex-1 bg-transparent text-xs font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none"
                    />
                    <button onClick={onClose} className="p-1 rounded text-[#8a879c] hover:text-[#16151f]">
                        <X size={14} />
                    </button>
                </div>

                {/* List */}
                <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    {filtered.map((lang) => {
                        const isCurrent = lang.id.toLowerCase() === currentLanguage.toLowerCase();
                        return (
                            <button
                                key={lang.id}
                                onClick={() => {
                                    onSelectLanguage(lang.id);
                                    onClose();
                                }}
                                className={`w-full h-8 px-3 rounded-xl flex items-center justify-between text-xs transition-colors ${
                                    isCurrent
                                        ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa] font-semibold'
                                        : 'text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                                }`}
                            >
                                <div className="flex items-center gap-2">
                                    <Code2 size={13} className="opacity-60" />
                                    <span>{lang.name}</span>
                                    <span className="text-[10px] text-[#8a879c] font-mono">{lang.ext}</span>
                                </div>
                                {isCurrent && <Check size={13} className="text-[#7c5cff]" />}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
