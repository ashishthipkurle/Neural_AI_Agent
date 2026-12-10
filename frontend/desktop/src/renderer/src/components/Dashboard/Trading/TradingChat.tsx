import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Send, Bot, User, Loader2, Sparkles } from 'lucide-react';
import { getBackendBaseUrl } from '../../../lib/backendUrl';
import { useTradingStore } from '../../../store/tradingStore';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: string;
  timestamp: number;
}

interface TradingChatProps {
  apiBase?: string;
}

export default function TradingChat({ apiBase = getBackendBaseUrl() }: TradingChatProps) {
  const selectedSymbol = useTradingStore((s) => s.selectedSymbol);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Trading Intelligence Copilot ready. Ask me about bias, confidence, regime, sizing, risk, screener, or request a full summary.',
      source: 'system',
      timestamp: Date.now(),
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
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

  const scrollToBottom = () => {
    if (!userScrolledUp) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = async () => {
    if (!input.trim() || loading) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: input.trim(),
      timestamp: Date.now(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch(`${apiBase}/api/trading/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: userMsg.content,
          message: userMsg.content,
          symbol: selectedSymbol,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: data.reply || data.response || 'No response data from copilot.',
            source: data.source,
            timestamp: Date.now(),
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: `Trading copilot query error: ${res.statusText}`,
            timestamp: Date.now(),
          },
        ]);
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `Connection error: ${err.message || 'Engine unreachable'}`,
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const quickQueries = ['What’s the bias?', 'Risk mode?', 'Confidence?', 'Summary'];

  return (
    <div className="flex-1 flex flex-col glass-surface border border-[rgba(22,21,40,0.08)] rounded-[18px] shadow-glass overflow-hidden min-h-[360px]">
      {/* Header */}
      <div className="p-3 border-b border-[rgba(22,21,40,0.06)] flex items-center gap-2">
        <Sparkles size={14} className="text-[#0369a1]" />
        <span className="text-[#16151f] text-xs font-sans font-semibold">
          Trading copilot
        </span>
      </div>

      {/* Messages */}
      <div
        ref={chatContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto custom-scrollbar p-3 flex flex-col gap-2.5 max-h-[220px] shilpi-chat-selectable select-text"
      >
        <AnimatePresence>
          {messages.map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2 }}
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
                className={`max-w-[85%] rounded-[14px] px-3 py-2 text-xs leading-relaxed font-sans whitespace-pre-wrap border shadow-xs ${
                  msg.role === 'user'
                    ? 'bg-sky-50 border-sky-200 text-[#0369a1] font-medium'
                    : 'bg-white/90 border-[rgba(22,21,40,0.08)] text-[#16151f]'
                }`}
              >
                {msg.content}
                {msg.source && msg.role === 'assistant' && (
                  <div className="mt-1 text-[10px] text-[#8a879c] font-mono">
                    Source: {msg.source}
                  </div>
                )}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>

        {loading && (
          <div className="flex items-center gap-2 px-2 py-1 text-xs text-[#6d6b80]">
            <Loader2 size={12} className="text-[#0369a1] animate-spin" />
            <span>Analyzing engine state…</span>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Queries */}
      <div className="px-3 py-1.5 flex gap-1.5 flex-wrap border-t border-[rgba(22,21,40,0.04)] bg-white/40">
        {quickQueries.map((q) => (
          <button
            key={q}
            onClick={() => {
              setInput(q);
              setTimeout(() => handleSend(), 50);
            }}
            className="px-2.5 py-1 rounded-full border border-[rgba(22,21,40,0.08)] bg-white/80 hover:bg-white text-[#6d6b80] hover:text-[#16151f] text-[11px] font-sans transition-colors cursor-pointer shadow-xs"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Input */}
      <div className="p-3 border-t border-[rgba(22,21,40,0.06)] bg-white/60">
        <div className="relative flex items-center bg-white/95 border border-[rgba(22,21,40,0.1)] rounded-full pl-3.5 pr-2 py-1 shadow-[0_2px_8px_-2px_rgba(22,21,40,0.04)] focus-within:border-[rgba(22,21,40,0.22)] focus-within:shadow-[0_4px_16px_-2px_rgba(22,21,40,0.08)] transition-all">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSend()}
            placeholder="Command the trading AI…"
            className="w-full bg-transparent border-0 border-none outline-none focus:outline-none focus:ring-0 text-xs text-[#16151f] placeholder:text-[#8a879c]"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || loading}
            aria-label="Send copilot message"
            className="w-7 h-7 rounded-full bg-[#16151f] hover:bg-[#2c2a3b] disabled:opacity-30 text-white flex items-center justify-center transition-all shadow-xs active:scale-95 shrink-0"
          >
            <Send size={12} className="translate-x-[0.5px]" />
          </button>
        </div>
      </div>
    </div>
  );
}
