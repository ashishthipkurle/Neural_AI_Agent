import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Moon, Sun, Check, Sliders, ShieldCheck } from 'lucide-react';
import type { ThemeMode } from '../../theme/tokens';

interface SettingsModalProps {
    open: boolean;
    onClose: () => void;
    themeMode: ThemeMode;
    onSelectTheme: (mode: ThemeMode) => void;
    fontSize: number;
    onChangeFontSize: (size: number) => void;
    tabSize: number;
    onChangeTabSize: (size: number) => void;
    minimap: boolean;
    onToggleMinimap: () => void;
    askBeforeEditing: boolean;
    onToggleAskBeforeEditing: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
    open,
    onClose,
    themeMode,
    onSelectTheme,
    fontSize,
    onChangeFontSize,
    tabSize,
    onChangeTabSize,
    minimap,
    onToggleMinimap,
    askBeforeEditing,
    onToggleAskBeforeEditing
}) => {
    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [open, onClose]);

    if (!open) return null;

    const modal = (
        <div className={themeMode === 'dark' ? 'dark' : ''}>
            <div
                className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200 select-none"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onClose();
                }}
            >
                <div
                    className="w-full max-w-[560px] rounded-[18px] bg-white/95 dark:bg-[#141320]/95 backdrop-blur-[24px] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] shadow-[0_25px_70px_-15px_rgba(0,0,0,0.35)] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 select-text"
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Header */}
                    <div className="h-14 px-6 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-lg bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa] flex items-center justify-center">
                                <Sliders size={16} />
                            </div>
                            <div>
                                <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">Settings</h2>
                                <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Configure Neural Code workspace and appearance</p>
                            </div>
                        </div>
                        <button
                            onClick={onClose}
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#6d6b80] hover:text-[#16151f] dark:text-[#9a97b0] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                        >
                            <X size={15} />
                        </button>
                    </div>

                    {/* Body */}
                    <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
                        {/* Theme Section */}
                        <div>
                            <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider block mb-3">
                                Appearance Theme
                            </label>
                            <div className="grid grid-cols-2 gap-3">
                                {/* Neural Light */}
                                <button
                                    onClick={() => onSelectTheme('light')}
                                    className={`p-3.5 rounded-xl border text-left flex flex-col justify-between transition-all ${
                                        themeMode === 'light'
                                            ? 'border-[#7c5cff] bg-[#7c5cff]/[0.06] shadow-sm'
                                            : 'border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] hover:bg-black/[0.02] dark:hover:bg-white/[0.02]'
                                    }`}
                                >
                                    <div className="flex items-center justify-between mb-2">
                                        <div className="flex items-center gap-2">
                                            <Sun size={16} className="text-[#d97706]" />
                                            <span className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Neural Light</span>
                                        </div>
                                        {themeMode === 'light' && <Check size={14} className="text-[#5838d6]" />}
                                    </div>
                                    <div className="h-6 w-full rounded bg-[#f5f6fb] border border-[rgba(22,21,40,0.08)] flex items-center px-2 text-[10px] text-[#6d6b80] font-mono">
                                        Pearl · Calm · Glass
                                    </div>
                                </button>

                                {/* Neural Dark */}
                                <button
                                    onClick={() => onSelectTheme('dark')}
                                    className={`p-3.5 rounded-xl border text-left flex flex-col justify-between transition-all ${
                                        themeMode === 'dark'
                                            ? 'border-[#7c5cff] bg-[#7c5cff]/[0.10] shadow-sm'
                                            : 'border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] hover:bg-black/[0.02] dark:hover:bg-white/[0.02]'
                                    }`}
                                >
                                    <div className="flex items-center justify-between mb-2">
                                        <div className="flex items-center gap-2">
                                            <Moon size={16} className="text-[#7c5cff]" />
                                            <span className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Neural Dark</span>
                                        </div>
                                        {themeMode === 'dark' && <Check size={14} className="text-[#7c5cff]" />}
                                    </div>
                                    <div className="h-6 w-full rounded bg-[#0c0b14] border border-[rgba(255,255,255,0.10)] flex items-center px-2 text-[10px] text-[#9a97b0] font-mono">
                                        Obsidian · Midnight · Glow
                                    </div>
                                </button>
                            </div>
                        </div>

                        {/* Editor Preferences */}
                        <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] pt-5">
                            <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider block mb-3">
                                Editor & Typography
                            </label>
                            <div className="space-y-4 text-xs">
                                {/* Font Size */}
                                <div className="flex items-center justify-between">
                                    <div>
                                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Font Size</div>
                                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Code editor font size (Geist Mono)</div>
                                    </div>
                                    <select
                                        value={fontSize}
                                        onChange={(e) => onChangeFontSize(Number(e.target.value))}
                                        className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] bg-white dark:bg-[#1a1829] text-[#16151f] dark:text-[#f3f2f8] font-mono text-xs focus:outline-none"
                                    >
                                        <option value={12}>12 px</option>
                                        <option value={13}>13 px (Default)</option>
                                        <option value={14}>14 px</option>
                                        <option value={16}>16 px</option>
                                    </select>
                                </div>

                                {/* Tab Size */}
                                <div className="flex items-center justify-between">
                                    <div>
                                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Tab Indentation</div>
                                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Number of spaces per indentation level</div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        {[2, 4].map((size) => (
                                            <button
                                                key={size}
                                                onClick={() => onChangeTabSize(size)}
                                                className={`px-3 py-1 rounded-lg border text-xs font-mono transition-colors ${
                                                    tabSize === size
                                                        ? 'border-[#7c5cff] bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa] font-semibold'
                                                        : 'border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] text-[#6d6b80]'
                                                }`}
                                            >
                                                {size} spaces
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* Minimap Toggle */}
                                <div className="flex items-center justify-between">
                                    <div>
                                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Code Minimap</div>
                                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Show high-level code thumbnail on the right side</div>
                                    </div>
                                    <button
                                        onClick={onToggleMinimap}
                                        className={`w-9 h-5 rounded-full transition-colors relative ${
                                            minimap ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                        }`}
                                    >
                                        <div
                                            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                                minimap ? 'left-5' : 'left-1'
                                            }`}
                                        />
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Agent Security & Approvals */}
                        <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] pt-5">
                            <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider block mb-3">
                                Agent Governance & Safety
                            </label>
                            <div className="flex items-center justify-between">
                                <div>
                                    <div className="font-medium text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                                        <ShieldCheck size={14} className="text-[#0f9d74]" />
                                        <span>Ask Before Editing</span>
                                    </div>
                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                        Require explicit user plan approval before modifying any files
                                    </div>
                                </div>
                                <button
                                    onClick={onToggleAskBeforeEditing}
                                    className={`w-9 h-5 rounded-full transition-colors relative ${
                                        askBeforeEditing ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                    }`}
                                >
                                    <div
                                        className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                            askBeforeEditing ? 'left-5' : 'left-1'
                                        }`}
                                    />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="h-14 px-6 border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-black/[0.02] dark:bg-white/[0.02] flex items-center justify-end">
                        <button
                            onClick={onClose}
                            className="px-4 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-xs font-medium shadow-sm transition-colors"
                        >
                            Done
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
