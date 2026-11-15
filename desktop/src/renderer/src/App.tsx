import React, { useState, useEffect, useRef } from "react";
import TopBar from "./components/TopBar";
import Sidebar from "./components/Sidebar";
import AIGlobe from "./components/AIGlobe";
import HeroGreeting from "./components/HeroGreeting";
import SuggestionChips from "./components/SuggestionChips";
import ReplyCard from "./components/ReplyCard";
import Composer from "./components/Composer";

// Existing Overlays & Views
import EdgeLights from "./components/EdgeLights";
import CodeEditorView from "./components/CodeEditor/CodeEditorView";
import Dashboard from "./components/Dashboard/Dashboard";
import TradingTerminal from "./components/Dashboard/TradingTerminal";
import CyberSecurityView from "./components/Dashboard/CyberSecurityView";
import WorkflowBuilderView from "./components/Dashboard/WorkflowBuilderView";
import ComputerControlView from "./components/Dashboard/ComputerControlView";
import ContentCreatorView from "./components/Dashboard/ContentCreatorView";

// Hooks
import { useSystemStats } from "./hooks/useSystemStats";
import { useAudioLevels } from "./hooks/useAudioLevels";
import { useAIState } from "./hooks/useAIState";
import DebugOverlay from "./components/DebugOverlay";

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
      className={`fixed right-4 top-[64px] bottom-4 z-40 w-[420px] rounded-[22px] glass-surface shadow-glass overflow-hidden flex flex-col border border-[rgba(22,21,40,0.12)] ${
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
  const [activeFeature, setActiveFeature] = useState<FeatureId | null>(null);
  const [liveFeedMode, setLiveFeedMode] = useState<"idle" | "camera" | "cctv">("idle");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  // Overlay Panels State
  const [showCodeEditor, setShowCodeEditor] = useState(false);
  const [codeEditorProjectPath, setCodeEditorProjectPath] = useState<string | null>(null);
  const [showTradingPanel, setShowTradingPanel] = useState(false);
  const [showCyberSecurity, setShowCyberSecurity] = useState(false);
  const [showComputerControl, setShowComputerControl] = useState(false);
  const [showWorkflow, setShowWorkflow] = useState(false);
  const [showContentCreator, setShowContentCreator] = useState(false);
  const [showDashboard, setShowDashboard] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageDimensions, setStageDimensions] = useState({ width: 800, height: 600 });
  const [globeFps, setGlobeFps] = useState(60);
  const [globeSpd, setGlobeSpd] = useState(0.16);

  // System Stats and Audio Hooks
  const stats = useSystemStats();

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

  // Global helper bindings for Electron menus
  useEffect(() => {
    window.electronAPI?.menu?.onToggleCodeEditor?.(() => {
      setShowCodeEditor((prev) => !prev);
    });

    (window as any).__openAgent = (agentKey: string | null) => {
      if (agentKey === "computer_control") setShowComputerControl(true);
      else if (agentKey === "workflow") setShowWorkflow(true);
      else if (agentKey === "content_creator") setShowContentCreator(true);
      else if (agentKey === "trading") setShowTradingPanel(true);
      else if (agentKey === "hacking") setShowCyberSecurity(true);
      else if (agentKey === "coding") setShowCodeEditor(true);
    };

    (window as any).__closeAllPanels = () => {
      setShowTradingPanel(false);
      setShowCyberSecurity(false);
      setShowCodeEditor(false);
      setShowDashboard(false);
      setShowComputerControl(false);
      setShowWorkflow(false);
      setShowContentCreator(false);
      setLiveFeedMode("idle");
      setActiveFeature(null);
    };

    return () => {
      delete (window as any).__openAgent;
      delete (window as any).__closeAllPanels;
    };
  }, []);

  // Agent selection handler: recolors UI, triggers brief working spin, opens view if specialized
  const handleSelectAgent = (id: AgentId) => {
    setActiveAgent(id);
    setActiveFeature(null);

    // Trigger short "working" spin per specification
    setAiState("working");
    setTimeout(() => {
      setAiState("idle");
    }, 700);

    // Route to specialized views
    if (id === "general") {
      (window as any).__closeAllPanels?.();
    } else if (id === "trading") {
      setShowTradingPanel(true);
    } else if (id === "hacking") {
      setShowCyberSecurity(true);
    } else if (id === "coding") {
      setShowCodeEditor(true);
    } else if (id === "computer_control") {
      setShowComputerControl(true);
    } else if (id === "workflow") {
      setShowWorkflow(true);
    } else if (id === "content_creator") {
      setShowContentCreator(true);
    }
  };

  // Feature selection handler
  const handleSelectFeature = (id: FeatureId) => {
    setActiveFeature((prev) => (prev === id ? null : id));
    if (id === "live_camera") {
      setLiveFeedMode((prev) => (prev === "camera" ? "idle" : "camera"));
    } else if (id === "surveillance") {
      setLiveFeedMode((prev) => (prev === "cctv" ? "idle" : "cctv"));
    } else if (id === "system_analysis") {
      setShowDashboard(true);
    } else if (id === "dashboard") {
      setShowDashboard(true);
    }
  };

  // Check if conversation has active messages (excluding system init message)
  const hasMessages = messages.some(
    (m) => m.id !== "init" && m.role !== "system"
  );

  // Trigger TTS voice playback in renderer when an assistant message arrives
  const lastSpokenMsgId = useRef<string>("init");
  useEffect(() => {
    if (messages.length > 0) {
      const lastMsg = messages[messages.length - 1];
      if (lastMsg.role === "assistant" && lastMsg.id !== "init" && lastMsg.id !== lastSpokenMsgId.current) {
        lastSpokenMsgId.current = lastMsg.id;
        // Clean markdown blocks for natural speech
        const textToSpeak = lastMsg.content.replace(/```[\s\S]*?```/g, "Code block provided.").slice(0, 400);
        playTTS(textToSpeak);
      }
    }
  }, [messages, playTTS]);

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
      {/* Edge Lights Indicator for INDRA Voice Pipeline */}
      <EdgeLights />

      {/* Top Bar (52px, drag region, telemetry, wordmark, window controls) */}
      <TopBar aiState={aiState} stats={stats} accentRgb={currentAccent} />

      {/* Main Content Area */}
      <div className="flex-1 flex pt-[52px] relative overflow-hidden">
        {/* Floating Glass Sidebar (268px) */}
        <Sidebar
          activeAgent={activeAgent}
          onSelectAgent={handleSelectAgent}
          activeFeature={activeFeature}
          onSelectFeature={handleSelectFeature}
          conversations={conversations}
          indraConversations={indraConversations}
          activeConversationId={activeConversationId}
          onSelectChat={loadChat}
          onCreateChat={handleCreateChat}
          onDeleteChat={deleteChat}
          onDeleteIndraChat={deleteIndraChat}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
        />

        {/* Mobile Sidebar Toggle Button (<820px) */}
        <button
          onClick={() => setIsMobileSidebarOpen(true)}
          className="md:hidden fixed left-4 top-[64px] z-30 p-2 rounded-xl bg-white/80 border border-[rgba(22,21,40,0.1)] shadow-sm text-[#16151f]"
        >
          <Menu size={18} />
        </button>

        {/* STAGE: Globe, Hero, Replies & Composer */}
        <main
          ref={stageRef}
          className="flex-1 flex flex-col items-center justify-between relative px-6 pb-6 overflow-hidden md:ml-[288px]"
        >
          {/* THE GLOBE: Full stage canvas with internal RAF positioning and easing */}
          <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
            <AIGlobe
              aiState={aiState}
              accentRgb={currentAccent}
              audioLevelsRef={levelsRef}
              updateAudioFrame={updateAudioFrame}
              reducedMotion={prefersReducedMotion}
              hasReplies={hasMessages}
              sizeScale={1.0}
              getByteFrequencyData={getByteFrequencyData}
              onStateChange={(next, _reason) => setAiState(next)}
              onFpsUpdate={(fps, spd) => {
                setGlobeFps(fps);
                setGlobeSpd(spd);
              }}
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
                  // Currently muted -> Turn mic ON and start listening
                  toggleMute(false);
                  setAiState("listening");
                } else if (aiState === "listening") {
                  // Currently listening -> Turn mic OFF
                  toggleMute(true);
                  setAiState("idle");
                } else {
                  // Currently unmuted & idle -> Turn mic OFF
                  toggleMute(true);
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
            onClose={() => setLiveFeedMode("idle")}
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

      {/* Specialized Agent & Feature Full-Screen Overlays */}
      {showCodeEditor && (
        <CodeEditorView
          onClose={() => setShowCodeEditor(false)}
          initialProjectPath={codeEditorProjectPath}
        />
      )}
      {showTradingPanel && (
        <TradingTerminal onClose={() => setShowTradingPanel(false)} />
      )}
      {showCyberSecurity && (
        <CyberSecurityView onClose={() => setShowCyberSecurity(false)} />
      )}
      {showComputerControl && (
        <ComputerControlView onClose={() => setShowComputerControl(false)} />
      )}
      {showWorkflow && (
        <WorkflowBuilderView onClose={() => setShowWorkflow(false)} />
      )}
      {showContentCreator && (
        <ContentCreatorView onClose={() => setShowContentCreator(false)} />
      )}
      <Dashboard isOpen={showDashboard} onClose={() => setShowDashboard(false)} />
    </div>
  );
}
