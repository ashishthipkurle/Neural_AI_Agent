import React, { useState, useEffect, useRef, useCallback, Suspense } from "react";
import TopBar from "./components/TopBar";
import Sidebar from "./components/Sidebar";
import AIGlobe from "./components/AIGlobe";
import HeroGreeting from "./components/HeroGreeting";
import SuggestionChips from "./components/SuggestionChips";
import ReplyCard from "./components/ReplyCard";
import Composer from "./components/Composer";

// Existing Overlays & Views (Heavy workbench views code-split on demand)
import EdgeLights from "./components/EdgeLights";
const CodeEditorView = React.lazy(() => import("./components/CodeEditor/CodeEditorView"));
const Dashboard = React.lazy(() => import("./components/Dashboard/Dashboard"));
const TradingTerminal = React.lazy(() => import("./components/Dashboard/TradingTerminal"));
const CyberSecurityView = React.lazy(() => import("./components/Dashboard/CyberSecurityView"));
const WorkflowBuilderView = React.lazy(() => import("./components/Dashboard/WorkflowBuilderView"));
const ComputerControlView = React.lazy(() => import("./components/Dashboard/ComputerControlView"));
const ContentCreatorView = React.lazy(() => import("./components/Dashboard/ContentCreatorView"));

// Hooks
import { useSystemStats } from "./hooks/useSystemStats";
import { useAudioLevels } from "./hooks/useAudioLevels";
import { useAIState } from "./hooks/useAIState";
import DebugOverlay from "./components/DebugOverlay";
const UnifiedSettingsModal = React.lazy(() =>
  import("./components/Settings/UnifiedSettingsModal").then((m) => ({ default: m.UnifiedSettingsModal }))
);
import { fetchUnifiedLlmSettings, syncProviderSettingsToFrontend } from "./lib/llmSettings";
import { safeSet, safeGet } from "./lib/safeStorage";

// Types
import type { AgentId, FeatureId } from "./types/neural";
import { AGENTS, FEATURES, getDarkAccent } from "./types/neural";
import { Menu, Eye, Camera, Minimize2, Maximize2, Activity, X } from "lucide-react";

/* ================= LIVE FEED PANEL (Camera / CCTV) ================= */
interface LiveFeedPanelProps {
  mode: "idle" | "camera" | "cctv";
  videoRef: React.RefObject<HTMLVideoElement>;
  onClose: () => void;
}

function LiveFeedPanel({ mode, videoRef, onClose }: LiveFeedPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const toggleFullscreen = () => {
    if (!panelRef.current) return;
    if (!isFullscreen) {
      panelRef.current.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
    setIsFullscreen(!isFullscreen);
  };

  useEffect(() => {
    let stream: MediaStream | null = null;
    const startCamera = async () => {
      if (mode !== "camera") return;
      setError(null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      } catch (err) {
        setError("Camera access denied or unavailable.");
      }
    };

    const stopCamera = () => {
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        stream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    if (mode === "camera") {
      startCamera();
    } else {
      stopCamera();
    }

    return () => stopCamera();
  }, [mode, videoRef]);

  if (mode === "idle") return null;

  return (
    <div
      ref={panelRef}
      className={`fixed right-[14px] top-[58px] bottom-[14px] z-40 w-[440px] max-w-[calc(100vw-28px)] rounded-[24px] bg-white/95 backdrop-blur-xl shadow-[0_2px_6px_rgba(22,21,40,0.04),0_18px_44px_-16px_rgba(40,30,90,0.18)] overflow-hidden flex flex-col border border-[rgba(22,21,40,0.10)] ${
        isFullscreen ? "!inset-0 !w-full !h-full !rounded-none z-50" : ""
      }`}
    >
      <div className="px-4 py-3 flex items-center justify-between border-b border-[rgba(22,21,40,0.08)] bg-white/60">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
          <span className="text-xs font-semibold text-[#16151f]">
            {mode === "camera" ? "Live Optical Stream" : "Surveillance CCTV Grid"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={toggleFullscreen}
            className="p-1 rounded-lg hover:bg-black/[0.05] text-[#6d6b80] transition-colors"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-rose-50 hover:text-rose-600 text-[#6d6b80] transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="flex-1 relative bg-black/[0.04] flex items-center justify-center overflow-hidden">
        {mode === "camera" && (
          <div className="absolute inset-0 flex flex-col bg-[#050505]">
            <div className="flex-1 relative overflow-hidden">
              {error ? (
                <div className="absolute inset-0 flex items-center justify-center text-rose-400 font-mono text-xs">
                  {error}
                </div>
              ) : (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              )}
            </div>
            <div className="px-3 py-2 bg-black/80 flex justify-between text-[11px] font-mono text-white/70">
              <span>OPTICAL-CAM-01</span>
              <span className="text-rose-400 animate-pulse">LIVE ●</span>
            </div>
          </div>
        )}

        {mode === "cctv" && (
          <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-1 p-1 bg-black">
            <div className="relative bg-[#0d1117] overflow-hidden border border-white/10 rounded-lg">
              <div className="absolute top-2 left-2 z-10 text-[9px] font-mono text-white/80 bg-black/60 px-1 rounded">
                CAM-01 • PRIMARY
              </div>
              <img
                src="http://localhost:8000/api/video_feed"
                alt="Live Surveillance"
                className="w-full h-full object-cover"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = "none";
                }}
              />
              <div className="absolute bottom-1 right-2 text-[9px] font-mono text-rose-400 animate-pulse">
                ● REC
              </div>
            </div>
            {[2, 3, 4].map((i) => (
              <div
                key={i}
                className="relative bg-[#0d1117] flex items-center justify-center border border-white/10 rounded-lg"
              >
                <div className="absolute top-2 left-2 text-[9px] font-mono text-white/40">
                  CAM-0{i}
                </div>
                <Activity size={18} className="text-white/20 animate-pulse" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ================= MAIN NEURAL APP ================= */
export default function App() {
  const [activeAgent, setActiveAgent] = useState<AgentId>("general");
  const [mountedAgents, setMountedAgents] = useState<Set<AgentId>>(() => new Set<AgentId>(["general"]));
  const [activeFeature, setActiveFeature] = useState<FeatureId | null>(null);
  const [liveFeedMode, setLiveFeedMode] = useState<"idle" | "camera" | "cctv">("idle");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return safeGet("neural_sidebar_collapsed") === "true";
  });

  // Feature overlays
  const [showDashboard, setShowDashboard] = useState(false);
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);
  const [globalSettingsTab, setGlobalSettingsTab] = useState<string>("routing");
  const [codeEditorProjectPath, setCodeEditorProjectPath] = useState<string | null>(null);

  useEffect(() => {
    void fetchUnifiedLlmSettings()
      .then((unified) => {
        syncProviderSettingsToFrontend(unified);
      })
      .catch(() => undefined);
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageDimensions, setStageDimensions] = useState({ width: 800, height: 600 });
  const [globeFps] = useState(60);
  const [globeSpd] = useState(0.16);
  const handleCloseToGeneral = useCallback(() => {
    setActiveAgent("general");
    setActiveFeature(null);
  }, []);

  // System Stats and Audio Hooks
  const stats = useSystemStats();

  const toggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      safeSet("neural_sidebar_collapsed", String(next));
      return next;
    });
  }, []);

  // Ctrl+B shortcut to toggle sidebar collapse
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebarCollapse();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleSidebarCollapse]);

  // Forward audio-triggered state changes (e.g. TTS finished -> idle)
  const handleAudioStateChange = useRef<((nextState: any, reason: string) => void) | null>(null);

  const {
    aiState,
    setAiState,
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
  } = useAIState((data) => {
    handleBackendAudioEventRef.current?.(data);
  });

  const {
    levelsRef,
    isMuted,
    toggleMute,
    toast,
    clearToast,
    playTTS,
    stopTTS,
    handleBackendAudioEvent,
    updateAudioFrame,
    setManualLevels,
    setForceSimulated,
    getByteFrequencyData,
  } = useAudioLevels(aiState, (nextState, reason) => {
    setAiState(nextState);
  });

  const handleBackendAudioEventRef = useRef(handleBackendAudioEvent);
  handleBackendAudioEventRef.current = handleBackendAudioEvent;

  // Prefers reduced motion
  const prefersReducedMotion = typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;

  // Current accent colors
  const currentAccent = AGENTS[activeAgent]?.accent || [45, 212, 191];

  // Set CSS Variables on document root when active agent changes
  useEffect(() => {
    const darkAccent = getDarkAccent(currentAccent);
    const root = document.documentElement;
    root.style.setProperty("--accent-rgb", `${currentAccent[0]} ${currentAccent[1]} ${currentAccent[2]}`);
    root.style.setProperty(
      "--accent-dark-rgb",
      `${darkAccent[0]} ${darkAccent[1]} ${darkAccent[2]}`
    );
  }, [currentAccent]);

  // Stage size observer
  useEffect(() => {
    const updateSize = () => {
      if (stageRef.current) {
        const { clientWidth, clientHeight } = stageRef.current;
        setStageDimensions({ width: clientWidth, height: clientHeight });
      }
    };
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  const isGeneralProcessingRef = useRef(isProcessing);
  isGeneralProcessingRef.current = isProcessing;
  const aiStateRef = useRef(aiState);
  aiStateRef.current = aiState;
  const switchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ensure every visited agent stays mounted across tab switches so active tasks continue running in the background
  useEffect(() => {
    setMountedAgents((prev) => {
      if (prev.has(activeAgent)) return prev;
      const next = new Set(prev);
      next.add(activeAgent);
      return next;
    });
  }, [activeAgent]);

  // Agent selection handler: preserves Indra & background agents without aborting/resetting active work
  const handleSelectAgent = useCallback((id: AgentId) => {
    setActiveAgent(id);
    setActiveFeature(null);
    setShowDashboard(false);
    if (switchTimerRef.current) {
      clearTimeout(switchTimerRef.current);
      switchTimerRef.current = null;
    }

    // Only pulse working spin when Indra is completely idle; never stomp active listening/thinking/speaking work
    if (!isGeneralProcessingRef.current && aiStateRef.current === "idle") {
      setAiState("working");
      switchTimerRef.current = setTimeout(() => {
        if (!isGeneralProcessingRef.current && aiStateRef.current === "working") {
          setAiState("idle");
        }
        switchTimerRef.current = null;
      }, 700);
    }
  }, [setAiState]);

  // Global helper bindings for Electron menus
  useEffect(() => {
    window.electronAPI?.menu?.onToggleCodeEditor?.(() => {
      setActiveAgent((prev) => (prev === "coding" ? "general" : "coding"));
    });

    (window as any).__openAgent = (agentKey: string | null) => {
      if (agentKey && agentKey in AGENTS) {
        handleSelectAgent(agentKey as AgentId);
      }
    };

    (window as any).__closeAllPanels = () => {
      handleSelectAgent("general");
      setShowDashboard(false);
      setLiveFeedMode("idle");
      setActiveFeature(null);
    };

    return () => {
      delete (window as any).__openAgent;
      delete (window as any).__closeAllPanels;
    };
  }, [handleSelectAgent]);

  // Handle shilpi:// URL deep links (shilpi://open?path=..., shilpi://agent?prompt=..., shilpi://settings?tab=...)
  useEffect(() => {
    const sysApi = (window.electronAPI || window.api)?.system;
    const applyDeepLink = (action: any) => {
      if (!action || !action.valid) return;
      if (action.action === "open" && action.path) {
        setCodeEditorProjectPath(String(action.path));
        handleSelectAgent("coding");
      } else if (action.action === "settings") {
        setGlobalSettingsTab(String(action.tab || "routing"));
        setShowGlobalSettings(true);
      } else if (action.action === "agent" && action.prompt) {
        handleSelectAgent("general");
        sendMessage(String(action.prompt));
      }
    };
    void sysApi?.consumePendingDeepLink?.().then(applyDeepLink).catch(() => undefined);
    const unsub = sysApi?.onDeepLink?.(applyDeepLink);
    return () => {
      unsub?.();
    };
  }, [handleSelectAgent, sendMessage]);

  // Feature selection handler
  const handleSelectFeature = (id: FeatureId) => {
    if (id === "live_camera") {
      setActiveFeature((prev) => (prev === id ? null : id));
      setLiveFeedMode((prev) => (prev === "camera" ? "idle" : "camera"));
    } else if (id === "surveillance") {
      setActiveFeature((prev) => (prev === id ? null : id));
      setLiveFeedMode((prev) => (prev === "cctv" ? "idle" : "cctv"));
    } else if (id === "system_analysis" || id === "dashboard") {
      if (showDashboard && activeFeature === id) {
        setShowDashboard(false);
        setActiveFeature(null);
      } else {
        setShowDashboard(true);
        setActiveFeature(id);
      }
    }
  };

  // Check if conversation has active messages (excluding system init message)
  const hasMessages = messages.some(
    (m) => m.id !== "init" && m.role !== "system"
  );

  // Backend VoiceSession handles Piper TTS natively and streams live spectrum over WebSocket.
  // Keeping track of last spoken message id cleanly without firing redundant /api/tts browser calls
  const lastSpokenMsgId = useRef<string>("init");
  useEffect(() => {
    if (messages.length > 0) {
      const lastMsg = messages[messages.length - 1];
      if (lastMsg.role === "assistant" && lastMsg.id !== "init" && lastMsg.id !== lastSpokenMsgId.current) {
        lastSpokenMsgId.current = lastMsg.id;
      }
    }
  }, [messages]);

  // Handle New Chat: clears messages and restores greeting
  const handleCreateChat = async () => {
    await createChat();
  };

  // Capture frame from video element
  const captureFrame = (): string | null => {
    if (!videoRef.current || liveFeedMode !== "camera") return null;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) return null;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg").split(",")[1];
      }
    } catch (e) {
      console.warn("Capture failed:", e);
    }
    return null;
  };

  // Send Command handler
  const handleSend = (text: string, attachedImage?: string | null) => {
    let imageToSend = attachedImage;
    if (!imageToSend && liveFeedMode === "camera") {
      imageToSend = captureFrame();
    }
    sendMessage(text, imageToSend);
  };

  // Calculate dynamic max-height for reply card so it never covers the globe
  // Stage height - globe position - composer height - margins
  const replyMaxHeight = Math.max(
    160,
    Math.min(360, Math.round(stageDimensions.height * 0.38))
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col neural-bg select-none">
      {/* Edge Lights Indicator for Indra Voice Pipeline */}
      <EdgeLights aiState={aiState} />

      {/* Top Bar (52px, drag region, telemetry, wordmark, window controls) */}
      <TopBar
        aiState={aiState}
        stats={stats}
        accentRgb={currentAccent}
        activeAgent={activeAgent}
        onOpenSettings={() => setShowGlobalSettings(true)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex pt-[52px] relative overflow-hidden">
        {/* Floating Glass Sidebar (268px expanded or 56px collapsed) */}
        <Sidebar
          activeAgent={activeAgent}
          onSelectAgent={handleSelectAgent}
          activeFeature={activeFeature}
          onSelectFeature={handleSelectFeature}
          conversations={conversations}
          indraConversations={indraConversations}
          activeConversationId={activeConversationId}
          onSelectChat={(id) => {
            setActiveAgent("general");
            loadChat(id);
          }}
          onCreateChat={() => {
            setActiveAgent("general");
            handleCreateChat();
          }}
          onDeleteChat={deleteChat}
          onDeleteIndraChat={deleteIndraChat}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapse}
          onOpenSettings={() => setShowGlobalSettings(true)}
          aiState={aiState}
          liveFeedMode={liveFeedMode}
          showDashboard={showDashboard}
        />

        {/* Mobile Sidebar Toggle Button (<820px) */}
        <button
          onClick={() => setIsMobileSidebarOpen(true)}
          className="md:hidden fixed left-4 top-[64px] z-[1060] p-2 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.12)] shadow-sm text-[#16151f] backdrop-blur-md transition-all"
          title="Toggle Navigation Menu"
        >
          <Menu size={18} />
        </button>

        {/* STAGE: Globe, Hero, Replies & Composer (Floating Section) */}
        <main
          ref={stageRef}
          className={`shilpi-floating-page shilpi-floating-page-surface ${
            isSidebarCollapsed ? "is-sidebar-collapsed" : ""
          } z-[20] flex flex-col items-center justify-between px-6 pb-6 ${
            activeAgent !== "general" ? "hidden pointer-events-none" : ""
          }`}
        >
          {/* THE GLOBE: Paused completely when hidden or on another agent tab */}
          <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
            <AIGlobe
              aiState={aiState}
              accentRgb={currentAccent}
              audioLevelsRef={levelsRef}
              updateAudioFrame={updateAudioFrame}
              reducedMotion={prefersReducedMotion}
              hasReplies={hasMessages}
              sizeScale={1.0}
              paused={activeAgent !== "general" || showDashboard}
              getByteFrequencyData={getByteFrequencyData}
              onStateChange={(next, _reason) => setAiState(next)}
            />
          </div>

          {/* Toast Notification (e.g. for Mic permission or warning) */}
          {toast && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-xl bg-white/90 border border-rose-200 text-rose-800 text-xs shadow-md flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
              <span>{toast}</span>
              <button
                onClick={clearToast}
                className="p-0.5 rounded hover:bg-rose-100 text-rose-600"
              >
                <X size={12} />
              </button>
            </div>
          )}

          {/* Middle Spacer to hold greeting and suggestion chips */}
          <div className="w-full flex-1 flex flex-col items-center justify-end z-10 pb-4">
            {!hasMessages && (
              <div className="flex flex-col items-center transition-opacity duration-300">
                <HeroGreeting visible={!hasMessages} />
                <SuggestionChips
                  activeAgent={activeAgent}
                  onSelectSuggestion={(prompt) => handleSend(prompt)}
                  visible={!hasMessages}
                />
              </div>
            )}
          </div>

          {/* Bottom Region: Reply Card + Composer */}
          <div className="w-full max-w-[680px] flex flex-col items-center z-20">
            {hasMessages && (
              <ReplyCard
                messages={messages}
                isProcessing={isProcessing}
                accentRgb={currentAccent}
                maxHeight={replyMaxHeight}
              />
            )}

            <Composer
              onSend={handleSend}
              isProcessing={isProcessing}
              onStop={() => {
                stopChat();
                stopTTS();
              }}
              isMuted={isMuted}
              onToggleMute={() => {
                if (isMuted) {
                  // Turn mic ON -> enable wake-word detection ("hey indra", "hii indra", "hey bro", "hii bro")
                  toggleMute(false);
                } else {
                  // Turn mic OFF -> disable wake-word & voice capture
                  toggleMute(true);
                  if (aiState === "listening") {
                    setAiState("idle");
                  }
                }
              }}
              accentRgb={currentAccent}
              isListening={aiState === "listening"}
            />
          </div>
        </main>

        {/* Live Feed Panel (Camera or Surveillance CCTV) */}
        {liveFeedMode !== "idle" && (
          <LiveFeedPanel
            mode={liveFeedMode}
            videoRef={videoRef}
            onClose={() => {
              setLiveFeedMode("idle");
              setActiveFeature(null);
            }}
          />
        )}
      </div>

      {/* Debug Overlay and Test Hooks (Ctrl+Shift+D) */}
      <DebugOverlay
        aiState={aiState}
        audioLevelsRef={levelsRef}
        fps={globeFps}
        spd={globeSpd}
        onSetState={(st) => setAiState(st)}
        onSetLevels={(levs) => setManualLevels(levs)}
        onUseSimulated={(sim) => setForceSimulated(sim)}
      />

      {/* Specialized Agent Views (Kept mounted once opened so running tasks & streams persist across switches) */}
      <Suspense fallback={null}>
        {mountedAgents.has("coding") && (
          <div className={activeAgent === "coding" ? "" : "hidden"} aria-hidden={activeAgent !== "coding"}>
            <CodeEditorView
              onClose={handleCloseToGeneral}
              initialProjectPath={codeEditorProjectPath}
              isSidebarCollapsed={isSidebarCollapsed}
              isActive={activeAgent === "coding"}
            />
          </div>
        )}
        {mountedAgents.has("trading") && (
          <div className={activeAgent === "trading" ? "" : "hidden"} aria-hidden={activeAgent !== "trading"}>
            <TradingTerminal
              onClose={() => handleSelectAgent("general")}
              isSidebarCollapsed={isSidebarCollapsed}
              isActive={activeAgent === "trading"}
            />
          </div>
        )}
        {mountedAgents.has("hacking") && (
          <div className={activeAgent === "hacking" ? "" : "hidden"} aria-hidden={activeAgent !== "hacking"}>
            <CyberSecurityView
              onClose={() => handleSelectAgent("general")}
              isSidebarCollapsed={isSidebarCollapsed}
              isActive={activeAgent === "hacking"}
            />
          </div>
        )}
        {mountedAgents.has("computer_control") && (
          <div className={activeAgent === "computer_control" ? "" : "hidden"} aria-hidden={activeAgent !== "computer_control"}>
            <ComputerControlView
              onClose={() => handleSelectAgent("general")}
              isSidebarCollapsed={isSidebarCollapsed}
            />
          </div>
        )}
        {mountedAgents.has("workflow") && (
          <div className={activeAgent === "workflow" ? "" : "hidden"} aria-hidden={activeAgent !== "workflow"}>
            <WorkflowBuilderView
              onClose={() => handleSelectAgent("general")}
              isSidebarCollapsed={isSidebarCollapsed}
              isActive={activeAgent === "workflow"}
            />
          </div>
        )}
        {mountedAgents.has("content_creator") && (
          <div className={activeAgent === "content_creator" ? "" : "hidden"} aria-hidden={activeAgent !== "content_creator"}>
            <ContentCreatorView
              onClose={() => handleSelectAgent("general")}
              isSidebarCollapsed={isSidebarCollapsed}
              isActive={activeAgent === "content_creator"}
            />
          </div>
        )}
        {showDashboard && (
          <Dashboard
            isOpen={showDashboard}
            isSidebarCollapsed={isSidebarCollapsed}
            onClose={() => {
              setShowDashboard(false);
              if (activeFeature === "dashboard" || activeFeature === "system_analysis") {
                setActiveFeature(null);
              }
            }}
          />
        )}
        {showGlobalSettings && (
          <UnifiedSettingsModal
            open={showGlobalSettings}
            onClose={() => {
              setShowGlobalSettings(false);
              setGlobalSettingsTab("routing");
            }}
            initialTab={globalSettingsTab as any}
          />
        )}
      </Suspense>
    </div>
  );
}
