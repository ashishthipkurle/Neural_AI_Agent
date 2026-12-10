import React from 'react';
import { Check, X } from 'lucide-react';

interface CopyToastProps {
  show: boolean;
  message?: string;
  onClose?: () => void;
}

export const CopyToast: React.FC<CopyToastProps> = ({
  show,
  message = 'Copied to clipboard',
  onClose
}) => {
  if (!show) return null;

  return (
    <div
      className="fixed bottom-32 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 px-4 py-2.5 rounded-[16px] text-xs font-medium shadow-2xl cc-toast-enter select-none pointer-events-auto"
      style={{
        background: 'var(--cc-primary-btn-bg)',
        color: '#ffffff',
        boxShadow: '0 12px 36px -10px rgba(59, 108, 240, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.25)'
      }}
      role="status"
      aria-live="polite"
    >
      <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">
        <Check size={13} strokeWidth={3} />
      </div>
      <span className="tracking-wide font-semibold">{message}</span>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="ml-1 opacity-70 hover:opacity-100 transition-opacity"
          aria-label="Dismiss toast"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
};
