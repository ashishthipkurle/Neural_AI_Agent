import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Send, Square, Trash2, Bot, User, Loader2, Sparkles } from 'lucide-react';
import { getBackendBaseUrl } from '../../../lib/backendUrl';
import { useTradingStore } from '../../../store/tradingStore';
import TradingModelPicker from './TradingModelPicker';

interface TradingChatProps {
  apiBase?: string;
  embedded?: boolean;
}

const chatMarkdownComponents = {
  h1: ({ children }: any) => (
    <h1 className="text-[12.5px] font-semibold text-[#16151f] mt-1.5 mb-1 first:mt-0">{children}</h1>
  ),
  h2: ({ children }: any) => (
    <h2 className="text-[12px] font-semibold text-[#16151f] mt-1.5 mb-1 first:mt-0">{children}</h2>
  ),
  h3: ({ children }: any) => (
    <h3 className="text-[11.5px] font-semibold text-[#0369a1] mt-1.5 mb-0.5 first:mt-0">{children}</h3>
  ),
  p: ({ children }: any) => (
    <p className="mb-1.5 last:mb-0 text-xs leading-relaxed text-[#16151f]">{children}</p>
  ),
  strong: ({ children }: any) => (
    <strong className="font-semibold text-[#16151f]">{children}</strong>
  ),
  ul: ({ children }: any) => (
    <ul className="list-disc pl-4 mb-1.5 last:mb-0 space-y-0.5 text-xs leading-relaxed text-[#16151f]">{children}</ul>
  ),
  ol: ({ children }: any) => (
    <ol className="list-decimal pl-4 mb-1.5 last:mb-0 space-y-0.5 text-xs leading-relaxed text-[#16151f]">{children}</ol>
  ),
  li: ({ children }: any) => <li className="pl-0.5">{children}</li>,
  code: ({ children }: any) => (
    <code className="px-1 py-0.5 rounded bg-slate-100 text-[#0369a1] font-mono text-[10.5px]">{children}</code>
  ),
  blockquote: ({ children }: any) => (
    <blockquote className="my-1.5 pl-2 border-l-2 border-[#0369a1]/40 text-[#4a485e] italic">{children}</blockquote>
  ),
};

export default function TradingChat({ apiBase = getBackendBaseUrl(), embedded = false }: TradingChatProps) {
  const {
    selectedSymbol,
    selectedTimeframe,
    chatModel,
    setChatModel,
    chatMessages,
    chatLoading,
    sendTradingChat,
    stopTradingChat,
    clearTradingChat,
  } = useTradingStore();

  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const handleScroll = () => {
    if (chatContainerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 50;
      setUserScrolledUp(!isNearBottom);
    }
  };

  useEffect(() => {
    if (!userScrolledUp) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages, userScrolledUp]);

  const handleSend = (overrideText?: string) => {
    const raw = typeof overrideText === 'string' ? overrideText : input;
    const text = raw.trim();
    if (!text || chatLoading) return;
    if (typeof overrideText !== 'string') setInput('');
    setUserScrolledUp(false);
    void sendTradingChat(text, apiBase);
  };

  const quickQueries = [
    'What’s the bias?',
    'Council?',
    'Positions?',
    'Calibration?',
    'Audit journal?',
    'Backtest 15m',
    'Summary',
  ];

  return (
    <div
      className={
        embedded
          ? 'flex-1 min-h-0 h-full flex flex-col overflow-hidden'
          : 'flex-1 min-h-0 h-full flex flex-col glass-surface border border-[rgba(22,21,40,0.08)] rounded-[18px] shadow-glass overflow-hidden'
      }
    >
      {/* Header (shown only when standalone) */}
      {!embedded && (
        <div className="px-3.5 py-2 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between gap-2 bg-white/40 shrink-0">
          <div className="flex items-center gap-1.5">
            <Sparkles size={13} className="text-[#0369a1]" />
            <span className="text-[#16151f] text-xs font-sans font-semibold">
              Kubera AI Copilot
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#6d6b80]">
            {selectedSymbol} · {selectedTimeframe}
          </span>
        </div>
      )}

      {/* Messages */}
      <div
        ref={chatContainerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar p-2.5 flex flex-col gap-2 shilpi-chat-selectable select-text"
      >
        <AnimatePresence>
          {chatMessages.map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16 }}
              className={`flex gap-2 items-start ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}
            >
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-xs ${
                  msg.role === 'user'
                    ? 'bg-sky-100 text-[#0369a1]'
                    : 'bg-white/90 border border-[rgba(22,21,40,0.08)] text-[#6d6b80]'
                }`}
              >
                {msg.role === 'user' ? <User size={12} /> : <Bot size={12} />}
              </div>
              <div
                className={`max-w-[85%] rounded-[14px] px-3 py-2 text-xs leading-relaxed font-sans border shadow-xs ${
                  msg.role === 'user'
                    ? 'bg-sky-50 border-sky-200 text-[#0369a1] font-medium whitespace-pre-wrap'
                    : 'bg-white/90 border-[rgba(22,21,40,0.08)] text-[#16151f]'
                }`}
              >
                {msg.role === 'user' ? (
                  msg.content
                ) : (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={chatMarkdownComponents}>
                    {msg.content}
                  </ReactMarkdown>
                )}
                {msg.source && msg.role === 'assistant' && (
                  <div className="mt-1.5 pt-1 border-t border-slate-100 text-[9.5px] text-[#8a879c] font-mono">
                    Source: {msg.source}
                  </div>
                )}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>

        {chatLoading && (
          <div className="flex items-center gap-2 px-2 py-1 text-xs text-[#6d6b80]">
            <Loader2 size={12} className="text-[#0369a1] animate-spin" />
            <span>Analyzing engine state…</span>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Queries + Clear */}
      <div className="px-2.5 py-1.5 flex items-center gap-1 flex-wrap border-t border-[rgba(22,21,40,0.04)] bg-white/40 shrink-0">
        {quickQueries.map((q) => (
          <button
            key={q}
            type="button"
            disabled={chatLoading}
            onClick={() => handleSend(q)}
            className="px-2 py-0.5 rounded-full border border-[rgba(22,21,40,0.08)] bg-white/85 hover:bg-white disabled:opacity-50 text-[#6d6b80] hover:text-[#16151f] text-[10px] font-sans transition-colors cursor-pointer shadow-xs"
          >
            {q}
          </button>
        ))}
        {chatMessages.length > 1 && (
          <button
            type="button"
            onClick={clearTradingChat}
            title="Clear chat history"
            className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded-full border border-slate-200/80 bg-white/80 hover:bg-rose-50 text-[#8a879c] hover:text-[#e5484d] text-[10px] font-sans transition-colors"
          >
            <Trash2 size={9.5} />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Input Composer (Shilpi-style with Model Selector) */}
      <div className="p-2.5 border-t border-[rgba(22,21,40,0.06)] bg-white/60 shrink-0">
        <div className="relative flex flex-col bg-white border border-[rgba(22,21,40,0.12)] rounded-2xl shadow-[0_2px_8px_-2px_rgba(22,21,40,0.05)] focus-within:border-[rgba(22,21,40,0.24)] focus-within:shadow-[0_4px_16px_-2px_rgba(22,21,40,0.08)] transition-all">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            rows={1}
            placeholder={`Ask Kubera Copilot about ${selectedSymbol}…`}
            className="w-full resize-none bg-transparent border-0 outline-none focus:outline-none focus:ring-0 text-xs text-[#16151f] placeholder:text-[#8a879c] px-3 pt-2 pb-1 leading-relaxed min-h-[34px] max-h-[84px] overflow-y-auto"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-1.5 min-w-0">
            <div className="flex-1 min-w-0">
              <TradingModelPicker
                value={chatModel}
                onChange={setChatModel}
                placement="up"
                align="left"
                variant="pill"
                disabled={chatLoading}
              />
            </div>
            {chatLoading ? (
              <button
                type="button"
                onClick={stopTradingChat}
                aria-label="Stop response"
                title="Stop generating"
                className="w-7 h-7 rounded-full bg-rose-500 hover:bg-rose-600 text-white flex items-center justify-center transition-all shadow-xs active:scale-95 shrink-0"
              >
                <Square size={10} className="fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleSend()}
                disabled={!input.trim()}
                aria-label="Send copilot message"
                className="w-7 h-7 rounded-full bg-[#16151f] hover:bg-[#2c2a3b] disabled:opacity-30 text-white flex items-center justify-center transition-all shadow-xs active:scale-95 shrink-0"
              >
                <Send size={12} className="translate-x-[0.5px]" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
