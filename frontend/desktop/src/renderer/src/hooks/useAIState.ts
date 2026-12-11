import { useState, useEffect, useRef, useCallback } from "react";
import type { AIState, Message, Conversation } from "../types/neural";
import { normalizeState } from "../types/neural";
import { api } from "../lib/api";
import { backendUrl, backendWsUrl } from "../lib/backendUrl";

export function useAIState(onVoiceEvent?: (data: any) => void) {
  const [aiState, setAiState] = useState<AIState>("idle");
  const aiStateRef = useRef<AIState>("idle");
  const listeningLockUntilRef = useRef<number>(0);
  const pendingTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceSpeakingActiveRef = useRef<boolean>(false);
  const lastVoiceSpeakingAtRef = useRef<number>(0);
  const speakingEnteredAtRef = useRef<number>(0);

  const transitionState = useCallback((rawState: string, reason: string) => {
    const nextState = normalizeState(rawState);
    const prev = aiStateRef.current;

    // Hold "listening" for at least 600 ms so the morph is clearly visible
    if (prev === "listening" && nextState !== "listening") {
      const remainingHold = listeningLockUntilRef.current - Date.now();
      if (remainingHold > 0) {
        if (pendingTransitionTimerRef.current) clearTimeout(pendingTransitionTimerRef.current);
        pendingTransitionTimerRef.current = setTimeout(() => {
          transitionState(nextState, `${reason} (after 600ms hold)`);
        }, remainingHold);
        return;
      }
    }

    if (pendingTransitionTimerRef.current) {
      clearTimeout(pendingTransitionTimerRef.current);
      pendingTransitionTimerRef.current = null;
    }

    if (nextState === "listening") {
      listeningLockUntilRef.current = Date.now() + 600;
    }

    if (prev !== nextState) {
      if (nextState === "speaking") {
        speakingEnteredAtRef.current = Date.now();
      } else {
        voiceSpeakingActiveRef.current = false;
      }
      console.debug("[ai-state]", prev, "->", nextState, reason, `(raw: "${rawState}")`);
      aiStateRef.current = nextState;
      setAiState(nextState);
    }
  }, []);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "init",
      role: "assistant",
      content: "Indra interface initialized, sir. All systems are at your disposal. How may I assist you?",
    },
  ]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [indraConversations, setIndraConversations] = useState<Conversation[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);

  const chatAbortRef = useRef<AbortController | null>(null);
  const fetchingConvosRef = useRef(false);
  const lastConvSigRef = useRef<string>("");
  const lastIndraSigRef = useRef<string>("");
  const next8001ProbeAtRef = useRef<number>(0);

  // Report Indra ('general') background processing status to Sidebar even while user views another agent
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("agent:status", { detail: { agentId: "general", isWorking: isProcessing } }));
  }, [isProcessing]);

  // Fetch Conversations from backend (uses 127.0.0.1 + timeouts + hidden guard so background/dead ports never pile up)
  const fetchConversations = useCallback(async () => {
    if (document.hidden || fetchingConvosRef.current) return;
    fetchingConvosRef.current = true;
    try {
      // Port 8000 (Neural)
      try {
        const res = await fetch(backendUrl("/api/conversations"), {
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data) ? data : [];
          const sig = JSON.stringify(list.map((c: any) => `${c.id}:${c.title}:${c.updated_at || ""}`));
          if (sig !== lastConvSigRef.current) {
            lastConvSigRef.current = sig;
            setConversations(list);
          }
        }
      } catch {
        // Offline fallback
      }

      // Port 8001 (Indra) — back off for 60s when not running so Windows TCP retries don't clog sockets
      const now = Date.now();
      if (now >= next8001ProbeAtRef.current) {
        try {
          const res = await fetch("http://127.0.0.1:8001/api/indra/conversations", {
            signal: AbortSignal.timeout(600),
          });
          if (res.ok) {
            const data = await res.json();
            const list = Array.isArray(data) ? data : [];
            const sig = JSON.stringify(list.map((c: any) => `${c.id}:${c.title}:${c.updated_at || ""}`));
            if (sig !== lastIndraSigRef.current) {
              lastIndraSigRef.current = sig;
              setIndraConversations(list);
            }
          } else {
            next8001ProbeAtRef.current = now + 60000;
          }
        } catch {
          next8001ProbeAtRef.current = now + 60000;
        }
      }
    } finally {
      fetchingConvosRef.current = false;
    }
  }, []);

  useEffect(() => {
    void fetchConversations();
    const onVis = () => {
      if (!document.hidden) {
        setTimeout(() => {
          void fetchConversations();
        }, 300);
      }
    };
    const interval = setInterval(() => {
      void fetchConversations();
    }, 10000);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [fetchConversations]);

  // Create New Chat
  const createChat = useCallback(async () => {
    try {
      const res = await fetch(backendUrl("/api/conversations"), { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setActiveConversationId(data.id);
        setMessages([]);
        fetchConversations();
        return data;
      }
      throw new Error("Server error");
    } catch {
      const localId = "local-" + Date.now().toString(36);
      setActiveConversationId(localId);
      setMessages([]);
      return { id: localId, title: "New Session" };
    }
  }, [fetchConversations]);

  // Load Conversation
  const loadChat = useCallback(async (id: string) => {
    try {
      setActiveConversationId(id);
      const res = await fetch(backendUrl("/api/conversations/load"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: id }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.messages)) {
          setMessages(data.messages);
        }
      }
    } catch (err) {
      console.warn("Failed to load chat history:", err);
    }
  }, []);

  // Delete Conversation
  const deleteChat = useCallback(
    async (id: string) => {
      try {
        await fetch(backendUrl(`/api/conversations/${id}`), { method: "DELETE" });
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (id === activeConversationId) {
          setActiveConversationId(null);
          setMessages([]);
        }
      } catch (err) {
        console.warn("Failed to delete chat:", err);
      }
    },
    [activeConversationId]
  );

  const deleteIndraChat = useCallback(async (id: string) => {
    try {
      await fetch(`http://localhost:8001/api/indra/conversations/${id}`, { method: "DELETE" });
      setIndraConversations((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      console.warn("Failed to delete indra chat:", err);
    }
  }, []);

  // Handle Synchronized events from WebSocket / IPC
  const handleSyncEvent = useCallback((data: any) => {
    // Forward to audio levels hook if provided
    onVoiceEvent?.(data);

    const { type, role, text, timestamp, partial, metadata } = data;
    const messageId = timestamp || Date.now().toString();

    if (metadata?.source === "phantom") return;

    const lowerText = text?.toLowerCase() || "";

    // 1. Handle standard voice & execution lifecycle events (WebSocket / IPC)
    if (type === "voice.listening.start" || type === "voice_listening_start") {
      transitionState("listening", "voice.listening.start event");
      return;
    }
    if (type === "voice.listening.stop" || type === "voice_listening_stop") {
      transitionState("thinking", "voice.listening.stop event");
      return;
    }
    if (type === "llm.start" || type === "llm_start") {
      transitionState("thinking", "llm.start event");
      return;
    }
    if (type === "tool.start" || type === "tool_start") {
      transitionState("working", "tool.start event");
      return;
    }
    if (type === "tool.end" || type === "tool_end") {
      transitionState("thinking", "tool.end event");
      return;
    }
    if (type === "tts.start" || type === "tts_start") {
      voiceSpeakingActiveRef.current = true;
      lastVoiceSpeakingAtRef.current = Date.now();
      transitionState("speaking", "tts.start event");
      setIsProcessing(false);
      return;
    }
    if (type === "tts.end" || type === "tts_end") {
      voiceSpeakingActiveRef.current = false;
      transitionState("idle", "tts.end event");
      return;
    }

    if (type === "audio_levels" && aiStateRef.current === "speaking") {
      lastVoiceSpeakingAtRef.current = Date.now();
    }

    // 2. Handle voice_state events from Python VoiceSession
    if (type === "voice_state") {
      const s = String(data.state).toUpperCase();
      if (s === "LISTENING") {
        voiceSpeakingActiveRef.current = false;
        transitionState("listening", "Backend voice_state: LISTENING");
      } else if (s === "SPEAKING") {
        voiceSpeakingActiveRef.current = true;
        lastVoiceSpeakingAtRef.current = Date.now();
        transitionState("speaking", "Backend voice_state: SPEAKING");
        setIsProcessing(false);
      } else if (s === "THINKING" || s === "PROCESSING") {
        voiceSpeakingActiveRef.current = false;
        transitionState("thinking", "Backend voice_state: THINKING");
      } else if (s === "ACTING") {
        voiceSpeakingActiveRef.current = false;
        transitionState("working", "Backend voice_state: ACTING");
      } else if (s === "IDLE") {
        voiceSpeakingActiveRef.current = false;
        transitionState("idle", "Backend voice_state: IDLE");
        setIsProcessing(false);
      }
    }

    // 3. Map standard events to state:
    if (type === "stt" || (type === "status" && lowerText.includes("listening"))) {
      transitionState("listening", "STT input active");
    } else if (type === "assistant") {
      if (metadata?.speak !== false) {
        transitionState("speaking", "Assistant token stream / response");
      } else if (aiStateRef.current === "thinking" || aiStateRef.current === "working") {
        transitionState("idle", "Silent assistant message");
      }
      setIsProcessing(false);
    } else if (type === "action" || type === "step" || lowerText.includes("tool") || lowerText.includes("browse")) {
      transitionState("working", "Action/step task in progress");
    } else if (type === "status" && lowerText.includes("processing")) {
      transitionState("thinking", "System status processing");
    } else if (type === "status" && lowerText.includes("microphone muted")) {
      if (aiStateRef.current === "listening") {
        transitionState("idle", "Microphone muted");
      }
      setIsProcessing(false);
    } else if (
      (type === "status" && (text === "Done" || text === "Stopped")) ||
      lowerText.includes("mission complete") ||
      lowerText.includes("mission failed")
    ) {
      if (text === "Stopped") {
        voiceSpeakingActiveRef.current = false;
        if (chatAbortRef.current) {
          chatAbortRef.current.abort();
          chatAbortRef.current = null;
        }
        transitionState("idle", "Stopped by user");
      } else {
        const recentVoiceSpeech =
          voiceSpeakingActiveRef.current && Date.now() - lastVoiceSpeakingAtRef.current < 1500;
        if (aiStateRef.current !== "speaking" || !recentVoiceSpeech) {
          voiceSpeakingActiveRef.current = false;
          transitionState("idle", "Done or completed");
        }
      }
      setIsProcessing(false);
    }

    // Programmatic text injection when Sutra Desktop itself is the foreground target
    if (type === "composer_insert" && typeof text === "string" && text.length > 0) {
      window.dispatchEvent(
        new CustomEvent("sutra:composer-insert", { detail: { text } })
      );
      return;
    }

    if (type === "agent_cancelled") {
      if (chatAbortRef.current) {
        chatAbortRef.current.abort();
        chatAbortRef.current = null;
      }
      transitionState("idle", "Agent stopped from overlay");
      setIsProcessing(false);
      setMessages((prev) => prev.filter((m) => m.id !== "step-progress" && m.id !== "loading-indicator"));
      return;
    }

    if (type === "multitask_end" && data?.metadata?.outcome === "stopped") {
      if (chatAbortRef.current) {
        chatAbortRef.current.abort();
        chatAbortRef.current = null;
      }
      transitionState("idle", "Multitask stopped by user");
      setIsProcessing(false);
      setMessages((prev) => prev.filter((m) => m.id !== "step-progress" && m.id !== "loading-indicator"));
      return;
    }

    // Wake event
    if (type === "wake") {
      transitionState("listening", "Wake word detected");
      setMessages((prev) => prev.filter((m) => m.id !== "partial-stt"));
      return;
    }

    // Process chat messages
    if (type === "stt" || type === "assistant" || type === "status" || type === "error" || type === "action" || type === "step") {
      setMessages((prev) => {
        // Partial STT
        if (type === "stt" && partial) {
          if (!text?.trim()) return prev;
          const lastMsg = prev[prev.length - 1];
          if (lastMsg && lastMsg.role === "user" && lastMsg.id === "partial-stt") {
            return [...prev.slice(0, -1), { ...lastMsg, content: text }];
          }
          return [...prev, { id: "partial-stt", role: "user", content: text }];
        }

        // Final STT
        if (type === "stt" && !partial) {
          const filtered = prev.filter((m) => m.id !== "partial-stt");
          if (filtered.length > 0 && filtered[filtered.length - 1].content === text) {
            return filtered;
          }
          return [...filtered, { id: messageId, role: "user", content: text }];
        }

        // Step progress
        if (type === "step") {
          const withoutLoading = prev.filter((m) => m.id !== "loading-indicator");
          const existingIdx = withoutLoading.findIndex((m) => m.id === "step-progress");
          const existingContent = existingIdx >= 0 ? withoutLoading[existingIdx].content : "";
          const updatedContent = existingContent ? `${existingContent}\n${text}` : text;

          const stepMsg: Message = {
            id: "step-progress",
            role: "system",
            content: updatedContent,
            kind: "indicator",
          };

          if (existingIdx >= 0) {
            const updated = [...withoutLoading];
            updated[existingIdx] = stepMsg;
            return updated;
          }
          return [...withoutLoading, stepMsg];
        }

        // Status
        if (type === "status") {
          if (lowerText.includes("processing")) {
            const cleaned = prev.filter((m) => m.id !== "loading-indicator" && m.id !== "partial-stt");
            return [...cleaned, { id: "loading-indicator", role: "system", content: "Thinking…", kind: "indicator" }];
          }
          if (text === "Done" || text === "Stopped") {
            return prev.filter((m) => m.id !== "step-progress" && m.id !== "loading-indicator");
          }
          if (role === "assistant") {
            const cleaned = prev.filter((m) => m.id !== "loading-indicator");
            if (cleaned.length > 0 && cleaned[cleaned.length - 1].content === text) return cleaned;
            return [...cleaned, { id: messageId, role: "assistant", content: text }];
          }
          return prev;
        }

        // Assistant Message
        if (type === "assistant") {
          const cleaned = prev.filter(
            (m) => m.id !== "loading-indicator" && m.id !== "listening-indicator" && m.id !== "step-progress"
          );
          if (cleaned.length > 0 && cleaned[cleaned.length - 1].content === text) {
            return cleaned;
          }
          return [...cleaned, { id: messageId, role: "assistant", content: text }];
        }

        // Action Trace
        if (type === "action") {
          if (!text?.trim()) return prev;
          if (prev.length > 0 && prev[prev.length - 1].content === text) return prev;
          return [...prev, { id: messageId, role: "system", content: text, kind: "trace" }];
        }

        return prev;
      });
    }
  }, []);

  // Set up WebSocket and IPC listeners
  useEffect(() => {
    const ipcCleanup = api.agent.onSync(handleSyncEvent);

    let disposed = false;
    let ws8000: WebSocket | null = null;
    let reconnectTimer8000: ReturnType<typeof setTimeout> | null = null;

    // Port 8000: Neural Brain WebSocket (use 127.0.0.1 to skip Windows IPv6 fallback lag)
    const connectWS8000 = () => {
      if (disposed) return;
      try {
        ws8000 = new WebSocket(backendWsUrl("/api/ws"));
        ws8000.onopen = () => {
          console.log("[ws-8000] Connected to Indra Neural Brain");
          window.dispatchEvent(new CustomEvent("sutra:backend-connected"));
          if (!chatAbortRef.current) {
            fetch(backendUrl("/api/voice/status"), { signal: AbortSignal.timeout(1500) })
              .then((r) => (r.ok ? r.json() : null))
              .then((vs) => {
                const st = String(vs?.state || "").toUpperCase();
                if (st === "IDLE" && aiStateRef.current !== "idle") {
                  voiceSpeakingActiveRef.current = false;
                  transitionState("idle", "Reconciled IDLE on WS connect");
                }
              })
              .catch(() => {});
          }
        };
        ws8000.onmessage = (e) => {
          try {
            const parsed = JSON.parse(e.data);
            handleSyncEvent(parsed);
          } catch (err) {
            console.error("[ws-8000] Parse Error:", err);
          }
        };
        ws8000.onclose = () => {
          if (disposed) return;
          if (reconnectTimer8000) clearTimeout(reconnectTimer8000);
          reconnectTimer8000 = setTimeout(connectWS8000, 4000);
        };
        ws8000.onerror = () => {};
      } catch {
        if (!disposed) {
          if (reconnectTimer8000) clearTimeout(reconnectTimer8000);
          reconnectTimer8000 = setTimeout(connectWS8000, 4000);
        }
      }
    };

    connectWS8000();

    return () => {
      disposed = true;
      if (ipcCleanup) ipcCleanup();
      if (ws8000) {
        ws8000.onclose = null;
        ws8000.close();
      }
      if (reconnectTimer8000) clearTimeout(reconnectTimer8000);
    };
  }, [handleSyncEvent, transitionState]);

  // Safety watchdog: prevent globe from getting stuck in "speaking" waveform when no TTS is active
  useEffect(() => {
    if (aiState !== "speaking") return;
    let cancelled = false;

    const timer = setInterval(async () => {
      if (cancelled || aiStateRef.current !== "speaking") return;
      const now = Date.now();
      const sinceSpeechSignal = now - Math.max(speakingEnteredAtRef.current, lastVoiceSpeakingAtRef.current);
      if (sinceSpeechSignal < 1800) return;

      try {
        const res = await fetch(backendUrl("/api/voice/status"), {
          signal: AbortSignal.timeout(1200),
        });
        if (cancelled || aiStateRef.current !== "speaking") return;
        if (res.ok) {
          const vs = await res.json().catch(() => null);
          const backendState = String(vs?.state || "").toUpperCase();
          if (backendState && backendState !== "SPEAKING") {
            voiceSpeakingActiveRef.current = false;
            transitionState(backendState === "LISTENING" ? "listening" : "idle", `Speaking watchdog synced backend ${backendState}`);
            return;
          }
        }
      } catch {
        // Offline / unreachable backend falls through to local silence timeout
      }

      if (!cancelled && aiStateRef.current === "speaking" && !voiceSpeakingActiveRef.current && Date.now() - speakingEnteredAtRef.current > 2400) {
        transitionState("idle", "Speaking watchdog timed out without TTS");
      }
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [aiState, transitionState]);

  // Send Command / Message
  const sendMessage = useCallback(
    async (text: string, image?: string | null) => {
      if (!text.trim() && !image) return;

      const userMsgId = Date.now().toString();
      const userMessage: Message = {
        id: userMsgId,
        role: "user",
        content: text,
        image: image || undefined,
      };

      setMessages((prev) => [...prev, userMessage]);
      transitionState("thinking", "User command submitted");
      setIsProcessing(true);

      const controller = new AbortController();
      chatAbortRef.current = controller;

      try {
        const payload: Record<string, any> = { message: text };
        if (image) payload.image = image;

        const res = await fetch(backendUrl("/api/chat"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const body = await res.json().catch(() => null);
        const replyText = typeof body?.response === "string" ? body.response.trim() : "";

        if (replyText) {
          setMessages((prev) => {
            const cleaned = prev.filter(
              (m) => m.id !== "loading-indicator" && m.id !== "listening-indicator" && m.id !== "partial-stt"
            );
            if (cleaned.length > 0 && cleaned[cleaned.length - 1].content === replyText) {
              return cleaned;
            }
            return [
              ...cleaned,
              {
                id: `${Date.now()}-reply`,
                role: "assistant",
                content: replyText,
              },
            ];
          });
        }

        const recentlyConfirmedSpeech =
          voiceSpeakingActiveRef.current && Date.now() - lastVoiceSpeakingAtRef.current < 1200;
        if (!replyText || !recentlyConfirmedSpeech) {
          transitionState("idle", replyText ? "Chat response complete" : "Chat response empty");
        }
        setIsProcessing(false);
        chatAbortRef.current = null;
      } catch (err: any) {
        chatAbortRef.current = null;
        setIsProcessing(false);
        if (err.name === "AbortError") {
          setMessages((prev) => [
            ...prev,
            {
              id: Date.now().toString(),
              role: "system",
              content: "Agent stopped by user.",
            },
          ]);
          transitionState("idle", "User aborted chat");
          return;
        }

        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "system",
            content: "⚠️ Neural backend communication paused. Local interface active.",
          },
        ]);
        transitionState("idle", "Error completing chat");
      }
    },
    [transitionState]
  );

  // Stop Chat & backend TTS
  const stopChat = useCallback(() => {
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
    fetch(backendUrl("/api/stop"), { method: "POST" }).catch(() => {});
    transitionState("idle", "User clicked Stop");
    setIsProcessing(false);
  }, [transitionState]);

  const setAiStateCallback = useCallback(
    (s: AIState) => transitionState(s, "Direct caller setAiState"),
    [transitionState]
  );

  return {
    aiState,
    setAiState: setAiStateCallback,
    messages,
    setMessages,
    activeConversationId,
    conversations,
    indraConversations,
    isProcessing,
    sendMessage,
    stopChat,
    createChat,
    loadChat,
    deleteChat,
    deleteIndraChat,
  };
}
