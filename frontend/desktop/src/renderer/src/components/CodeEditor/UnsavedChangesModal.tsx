import React from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Save, Trash2, X } from 'lucide-react';

interface UnsavedChangesModalProps {
    isOpen: boolean;
    fileName: string;
    onSave: () => void;
    onDiscard: () => void;
    onCancel: () => void;
}

export const UnsavedChangesModal: React.FC<UnsavedChangesModalProps> = ({
    isOpen,
    fileName,
    onSave,
    onDiscard,
    onCancel
}) => {
    if (!isOpen) return null;

    const modal = (
        <div
            onClick={onCancel}
            className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[420px] rounded-2xl bg-white dark:bg-[#1a1829] border border-[rgba(22,21,40,0.14)] dark:border-[rgba(255,255,255,0.14)] shadow-2xl p-5 flex flex-col space-y-4 animate-in zoom-in-95 duration-150"
            >
                <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                        <AlertCircle size={20} />
                    </div>
                    <div className="space-y-1">
                        <h3 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            Save changes to "{fileName}"?
                        </h3>
                        <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0] leading-relaxed">
                            Your changes will be permanently lost if you close this tab without saving.
                        </p>
                    </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]">
                    <button
                        onClick={onCancel}
                        className="h-8 px-3 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] text-xs text-[#6d6b80] dark:text-[#9a97b0] hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={onDiscard}
                        className="h-8 px-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/40 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition-colors"
                    >
                        Don't Save
                    </button>
                    <button
                        onClick={onSave}
                        className="h-8 px-4 rounded-xl bg-[#7c5cff] hover:bg-[#6844ed] text-white text-xs font-medium shadow-md shadow-[#7c5cff]/20 transition-colors"
                    >
                        Save
                    </button>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
