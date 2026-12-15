import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  name?: string;
  onClose?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Isolates rendering failures within an individual agent or overlay view so
 * a runtime error in one panel cannot wipe the rest of the Sutra UI.
 */
export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.name || 'view'}] Caught render error:`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="shilpi-floating-page shilpi-floating-page-surface z-[40] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-rose-500/25 bg-white/95 dark:bg-[#191826]/95 p-6 shadow-xl text-center space-y-4">
            <div className="mx-auto w-11 h-11 rounded-full bg-rose-500/10 text-rose-500 flex items-center justify-center">
              <AlertTriangle size={20} />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                {this.props.name ? `${this.props.name} encountered a problem` : 'View encountered a problem'}
              </h2>
              <p className="text-xs text-[#6d6b80] dark:text-[#a19fb8] break-words">
                {this.state.message}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#5b46e8] hover:bg-[#4c38d4] text-white text-xs font-medium"
              >
                <RotateCcw size={13} />
                Retry View
              </button>
              {this.props.onClose && (
                <button
                  type="button"
                  onClick={this.props.onClose}
                  className="px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs font-medium text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Back to Home
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
