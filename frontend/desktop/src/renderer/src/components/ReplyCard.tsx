import React, { useRef, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message } from "../types/neural";

interface ReplyCardProps {
  messages: Message[];
  isProcessing: boolean;
  accentRgb: [number, number, number];
  maxHeight?: number;
}

export default function ReplyCard({
  messages,
  isProcessing,
  accentRgb,
  maxHeight = 320,
}: ReplyCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  // Filter messages to hide internal system traces when not actively processing
  const visibleMessages = messages.filter((m) => {
    if (m.kind === "trace" && !isProcessing) return false;
    return true;
  });

  const handleScroll = () => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 60;
      setUserScrolledUp(!isNearBottom);
    }
  };

  useEffect(() => {
    if (containerRef.current && !userScrolledUp) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [visibleMessages, isProcessing]);

  if (visibleMessages.length === 0 && !isProcessing) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className="w-full max-w-[680px] rounded-[22px] glass-surface shadow-glass overflow-hidden flex flex-col border border-[rgba(22,21,40,0.08)] mb-3 transition-all duration-300 animate-in fade-in slide-in-from-bottom-4"
      style={{
        maxHeight: `${maxHeight}px`,
      }}
    >
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5 text-sm"
      >
        {visibleMessages.map((m) => {
          if (m.role === "user") {
            return (
              <div key={m.id} className="flex justify-end">
                <div
                  className="max-w-[85%] px-4 py-2.5 rounded-2xl text-xs sm:text-sm text-[#16151f] shadow-xs"
                  style={{
                    backgroundColor: `rgba(${accentRgb.join(",")}, 0.14)`,
                    border: `1px solid rgba(${accentRgb.join(",")}, 0.28)`,
                  }}
                >
                  {m.image && (
                    <img
                      src={`data:image/png;base64,${m.image}`}
                      alt="Attachment"
                      className="max-w-full h-auto rounded-lg mb-2 border border-[rgba(22,21,40,0.1)] object-contain max-h-48"
                    />
                  )}
                  <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                </div>
              </div>
            );
          }

          if (m.role === "system") {
            return (
              <div
                key={m.id}
                className="px-3.5 py-2 rounded-xl text-xs text-[#6d6b80] bg-black/[0.03] border border-[rgba(22,21,40,0.06)] italic"
              >
                {m.content}
              </div>
            );
          }

          // Assistant Message with accent orb avatar
          return (
            <div key={m.id} className="flex items-start gap-3">
              {/* Accent-orb avatar */}
              <div
                className="w-2.5 h-2.5 rounded-full mt-2 shrink-0 shadow-sm"
                style={{
                  backgroundColor: `rgb(${accentRgb.join(",")})`,
                  boxShadow: `0 0 10px rgba(${accentRgb.join(",")}, 0.6)`,
                }}
              />

              <div className="flex-1 text-[#16151f] text-xs sm:text-sm leading-relaxed markdown-body">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h1: ({ children }) => (
                      <h1 className="text-base font-semibold text-[#16151f] mt-2 mb-1">
                        {children}
                      </h1>
                    ),
                    h2: ({ children }) => (
                      <h2 className="text-sm font-semibold text-[#16151f] mt-2 mb-1">
                        {children}
                      </h2>
                    ),
                    p: ({ children }) => <p className="mb-2 leading-relaxed">{children}</p>,
                    ul: ({ children }) => (
                      <ul className="list-disc list-inside mb-2 space-y-0.5">{children}</ul>
                    ),
                    ol: ({ children }) => (
                      <ol className="list-decimal list-inside mb-2 space-y-0.5">{children}</ol>
                    ),
                    li: ({ children }) => <li className="text-[#16151f]/90">{children}</li>,
                    code: ({ className, children, ...props }) => {
                      const isBlock = className?.startsWith("language-");
                      if (isBlock) {
                        return (
                          <div className="my-2 rounded-xl overflow-hidden bg-white/80 border border-[rgba(22,21,40,0.08)] shadow-xs">
                            <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-[#6d6b80] bg-black/[0.03] border-b border-[rgba(22,21,40,0.06)]">
                              {className?.replace("language-", "") || "code"}
                            </div>
                            <pre className="p-3 overflow-x-auto text-xs font-mono text-[#16151f]">
                              <code {...props}>{children}</code>
                            </pre>
                          </div>
                        );
                      }
                      return (
                        <code
                          className="px-1.5 py-0.5 rounded bg-black/[0.05] text-accent-dark font-mono text-[0.85em]"
                          {...props}
                        >
                          {children}
                        </code>
                      );
                    },
                  }}
                >
                  {m.content}
                </ReactMarkdown>
              </div>
            </div>
          );
        })}

        {/* Thinking Indicator (3 bouncing dots) */}
        {isProcessing && (
          <div className="flex items-center gap-3">
            <div
              className="w-2.5 h-2.5 rounded-full shrink-0 shadow-sm"
              style={{
                backgroundColor: `rgb(${accentRgb.join(",")})`,
                boxShadow: `0 0 8px rgba(${accentRgb.join(",")}, 0.5)`,
              }}
            />
            <div className="flex items-center gap-1.5 py-1">
              <span
                className="w-2 h-2 rounded-full animate-bounce"
                style={{
                  backgroundColor: `rgb(${accentRgb.join(",")})`,
                  animationDelay: "0ms",
                }}
              />
              <span
                className="w-2 h-2 rounded-full animate-bounce"
                style={{
                  backgroundColor: `rgb(${accentRgb.join(",")})`,
                  animationDelay: "150ms",
                }}
              />
              <span
                className="w-2 h-2 rounded-full animate-bounce"
                style={{
                  backgroundColor: `rgb(${accentRgb.join(",")})`,
                  animationDelay: "300ms",
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

