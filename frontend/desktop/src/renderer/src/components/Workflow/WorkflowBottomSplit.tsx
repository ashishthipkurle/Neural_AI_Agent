import React, { useState, useRef, useEffect } from 'react';
import {
    Send,
    Bot,
    Activity,
    Trash2,
    Sparkles,
    CheckCircle2,
    AlertCircle,
    Info,
    Loader2
} from 'lucide-react';
import { ChatMessage, LogEntry } from './types';

interface WorkflowBottomSplitProps {
    chatMessages: ChatMessage[];
    isChatProcessing: boolean;
    logs: LogEntry[];
    onSendChatMessage: (message: string) => void;
    onClearLogs: () => void;
}

export const WorkflowBottomSplit: React.FC<WorkflowBottomSplitProps> = ({
    chatMessages,
    isChatProcessing,
    logs,
    onSendChatMessage,
    onClearLogs
}) => {
    const [input, setInput] = useState('');
    const chatScrollRef = useRef<HTMLDivElement>(null);
    const logsScrollRef = useRef<HTMLDivElement>(null);

    // Auto scroll chat
    useEffect(() => {
        if (chatScrollRef.current) {
            chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
        }
    }, [chatMessages, isChatProcessing]);

    // Auto scroll logs
    useEffect(() => {
        if (logsScrollRef.current) {
            logsScrollRef.current.scrollTop = logsScrollRef.current.scrollHeight;
        }
    }, [logs]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = input.trim();
        if (!trimmed || isChatProcessing) return;
        onSendChatMessage(trimmed);
        setInput('');
    };

    return (
        <section
            className="h-[230px] w-full shrink-0 flex flex-col md:flex-row border-t border-[rgba(22,21,40,0.10)] divide-y md:divide-y-0 md:divide-x divide-[rgba(22,21,40,0.10)] overflow-hidden"
            style={{
                backgroundColor: 'rgba(255, 255, 255, 0.82)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)'
            }}
            aria-label="Workflow Chat and Execution Logs"
        >
            {/* Left Pane: Chat with Workflow Agent */}
            <div className="flex-1 flex flex-col min-w-0 h-full">
                {/* Header */}
                <div className="px-4 py-2 flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] bg-white/40 shrink-0">
                    <div className="flex items-center gap-2">
                        <Sparkles size={13} className="text-[#d97706]" />
                        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#16151f]">
                            Chat with Workflow Agent
                        </h2>
                    </div>
                    <span className="text-[10px] text-[#8a879c] font-mono">
                        Natural Language Graph Builder
                    </span>
                </div>

                {/* Messages List */}
                <div
                    ref={chatScrollRef}
                    className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs font-sans"
                >
                    {chatMessages.length === 0 && (
                        <div className="py-6 px-3 text-center text-[#6d6b80] italic">
                            Describe a flow like &ldquo;Every morning read unread emails, summarize them with an AI agent, and send a notification&rdquo;
                        </div>
                    )}

                    {chatMessages.map(msg => (
                        <div
                            key={msg.id}
                            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                        >
                            <div
                                className={`max-w-[85%] rounded-2xl px-3.5 py-2 leading-relaxed shadow-2xs whitespace-pre-line ${
                                    msg.role === 'user'
                                        ? 'bg-[#16151f] text-white rounded-br-xs font-medium'
                                        : 'bg-white border border-[rgba(22,21,40,0.08)] text-[#16151f] rounded-bl-xs'
                                }`}
                            >
                                {msg.content}
                            </div>
                        </div>
                    ))}

                    {isChatProcessing && (
                        <div className="flex justify-start">
                            <div className="rounded-2xl rounded-bl-xs bg-white border border-[rgba(22,21,40,0.08)] px-3.5 py-2 flex items-center gap-1.5 shadow-2xs">
                                <Loader2 size={12} className="animate-spin text-[#d97706]" />
                                <span className="text-xs text-[#6d6b80]">Synthesizing workflow graph…</span>
                            </div>
                        </div>
                    )}
                </div>

                {/* Composer Form */}
                <form
                    onSubmit={handleSubmit}
                    className="p-2.5 border-t border-[rgba(22,21,40,0.06)] bg-white/50 flex items-center gap-2 shrink-0"
                >
                    <div className="flex-1 flex items-center gap-2 bg-white/95 rounded-full px-3.5 py-1.5 border border-[rgba(22,21,40,0.1)] shadow-[0_2px_8px_-2px_rgba(22,21,40,0.04)] focus-within:border-[rgba(22,21,40,0.22)] focus-within:shadow-[0_4px_16px_-2px_rgba(22,21,40,0.08)] transition-all">
                        <input
                            type="text"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            placeholder="Describe your workflow in plain English…"
                            disabled={isChatProcessing}
                            className="flex-1 bg-transparent border-0 border-none outline-none focus:outline-none focus:ring-0 text-xs text-[#16151f] placeholder:text-[#8a879c] font-sans disabled:opacity-50"
                            aria-label="Workflow description prompt"
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={isChatProcessing || !input.trim()}
                        className="w-8 h-8 rounded-full bg-[#16151f] hover:bg-[#2c2a3b] text-white flex items-center justify-center transition-all shadow-xs active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
                        title="Send prompt to build workflow"
                        aria-label="Send message"
                    >
                        <Send size={13} className="translate-x-[0.5px]" />
                    </button>
                </form>
            </div>

            {/* Right Pane: Execution Logs */}
            <div className="flex-1 flex flex-col min-w-0 h-full">
                {/* Header */}
                <div className="px-4 py-2 flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] bg-white/40 shrink-0">
                    <div className="flex items-center gap-2">
                        <Activity size={13} className="text-[#6d6b80]" />
                        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#16151f]">
                            Execution Logs
                        </h2>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-[10px] text-[#8a879c] font-mono">
                            {logs.length} lines
                        </span>
                        <button
                            type="button"
                            onClick={onClearLogs}
                            className="p-1 rounded-md hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                            title="Clear execution logs"
                            aria-label="Clear execution logs"
                        >
                            <Trash2 size={11} />
                        </button>
                    </div>
                </div>

                {/* Logs Stream */}
                <div
                    ref={logsScrollRef}
                    className="flex-1 overflow-y-auto p-3 space-y-1 font-mono text-[11px] leading-relaxed select-text"
                    role="log"
                    aria-label="Workflow execution log output"
                >
                    {logs.length === 0 ? (
                        <div className="py-6 text-center text-[#8a879c] italic">
                            No log events yet. Click Run to execute the workflow.
                        </div>
                    ) : (
                        logs.map(log => {
                            const levelColor =
                                log.level === 'ok'
                                    ? 'text-[#0f9d74]'
                                    : log.level === 'err'
                                    ? 'text-[#e5484d]'
                                    : log.level === 'run'
                                    ? 'text-[#f59e0b]'
                                    : log.level === 'warn'
                                    ? 'text-[#d97706]'
                                    : 'text-[#6d6b80]';

                            const tagLabel =
                                log.level === 'ok'
                                    ? '[OK]'
                                    : log.level === 'err'
                                    ? '[ERR]'
                                    : log.level === 'run'
                                    ? '[RUN]'
                                    : log.level === 'warn'
                                    ? '[WARN]'
                                    : '[INFO]';

                            return (
                                <div key={log.id} className="flex items-start gap-2 hover:bg-black/[0.02] px-1 py-0.5 rounded">
                                    <span className="text-[#8a879c] shrink-0">{log.timestamp}</span>
                                    <span className={`font-semibold shrink-0 ${levelColor}`}>
                                        {tagLabel}
                                    </span>
                                    <span className="text-[#16151f] break-all">{log.message}</span>
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
        </section>
    );
};
