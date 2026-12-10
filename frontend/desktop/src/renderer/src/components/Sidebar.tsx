import React, { useState, useEffect, useRef } from "react";
import {
  Plus,
  Search,
  ChevronDown,
  Trash2,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  MessageSquare,
  Settings,
} from "lucide-react";
import type { AgentId, FeatureId, Conversation, AIState } from "../types/neural";
import {
  TradingIcon,
  HackingIcon,
  CodingIcon,
  GeneralIcon,
  CpuIcon,
  SparkIcon,
  PenIcon,
  EyeIcon,
  CctvIcon,
  PulseIcon,
  GridIcon,
} from "./SidebarIcons";
import "./Sidebar.css";

interface SidebarProps {
  activeAgent: AgentId;
  onSelectAgent: (id: AgentId) => void;
  onHoverAgent?: (id: AgentId) => void;
  activeFeature: FeatureId | null;
  onSelectFeature: (id: FeatureId) => void;
  conversations: Conversation[];
  indraConversations: Conversation[];
  activeConversationId: string | null;
  onSelectChat: (id: string) => void;
  onCreateChat: () => void;
  onDeleteChat: (id: string) => void;
  onDeleteIndraChat: (id: string) => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenSettings?: () => void;
  aiState?: AIState;
  liveFeedMode?: "idle" | "camera" | "cctv";
  showDashboard?: boolean;
}

interface AgentItemConfig {
  id: AgentId;
  label: string;
  color: string;
  Icon: React.FC<{ size?: number; className?: string; active?: boolean }>;
  badge?: string;
}

interface FeatureItemConfig {
  id: FeatureId;
  label: string;
  color: string;
  Icon: React.FC<{ size?: number; className?: string }>;
}

// Data-driven config for Agents (clean without hardcoded static dots)
const AGENT_ITEMS: AgentItemConfig[] = [
  { id: 'trading', label: 'Kubera', color: '#0F766E', Icon: TradingIcon },
  { id: 'hacking', label: 'Vajra', color: '#C62828', Icon: HackingIcon },
  { id: 'coding', label: 'Shilpi', color: '#5B3DF5', Icon: CodingIcon },
  { id: 'general', label: 'Indra', color: '#1B7F4B', Icon: GeneralIcon, badge: 'HOME' },
  { id: 'computer_control', label: 'Vayu', color: '#B45309', Icon: CpuIcon },
  { id: 'workflow', label: 'Setu', color: '#A16207', Icon: SparkIcon },
  { id: 'content_creator', label: 'Vani', color: '#BE185D', Icon: PenIcon },
];

// Data-driven config for Features (clean without hardcoded static dots)
const FEATURE_ITEMS: FeatureItemConfig[] = [
  { id: 'live_camera', label: 'Live Camera', color: '#1D4ED8', Icon: EyeIcon },
  { id: 'surveillance', label: 'Surveillance CCTV', color: '#C62828', Icon: CctvIcon },
  { id: 'system_analysis', label: 'System Analysis', color: '#1B7F4B', Icon: PulseIcon },
  { id: 'dashboard', label: 'Dashboard', color: '#4A4660', Icon: GridIcon },
];

export default function Sidebar({
  activeAgent,
  onSelectAgent,
  onHoverAgent,
  activeFeature,
  onSelectFeature,
  conversations,
  indraConversations,
  activeConversationId,
  onSelectChat,
  onCreateChat,
  onDeleteChat,
  onDeleteIndraChat,
  isOpenMobile,
  onCloseMobile,
  isCollapsed = false,
  onToggleCollapse,
  onOpenSettings,
  aiState = "idle",
  liveFeedMode = "idle",
  showDashboard = false,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [indraExpanded, setIndraExpanded] = useState(true);
  const [backgroundWorkingAgents, setBackgroundWorkingAgents] = useState<Record<string, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Global Ctrl+K shortcut to focus search input
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Listen for agent status events from specialized agent views (e.g., CodeEditor planning/patching)
  useEffect(() => {
    const handleAgentStatus = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail && detail.agentId) {
        setBackgroundWorkingAgents((prev) => ({
          ...prev,
          [detail.agentId]: Boolean(detail.isWorking),
        }));
      }
    };
    window.addEventListener("agent:status", handleAgentStatus);
    return () => window.removeEventListener("agent:status", handleAgentStatus);
  }, []);

  // Determine dynamically if an agent is currently doing work in that page
  const isAgentWorking = (agentId: AgentId) => {
    // 1. Is there an active background execution reported for this agent?
    if (backgroundWorkingAgents[agentId]) return true;

    // 2. Is this the currently open page AND actively working, thinking, or generating?
    if (activeAgent === agentId) {
      return aiState === "working" || aiState === "thinking" || aiState === "speaking";
    }

    return false;
  };

  // Determine dynamically if a feature is currently open and working
  const isFeatureWorking = (featureId: FeatureId) => {
    if (featureId === "live_camera") {
      return liveFeedMode === "camera";
    }
    if (featureId === "surveillance") {
      return liveFeedMode === "cctv";
    }
    if (featureId === "system_analysis") {
      return activeFeature === "system_analysis" && Boolean(showDashboard);
    }
    if (featureId === "dashboard") {
      return Boolean(showDashboard);
    }
    return false;
  };

  // Merge all conversations under INDRA (General Agent)
  const filteredIndraChats = React.useMemo(() => {
    const listA = (conversations || []).map((c) => ({
      ...c,
      isIndraVoice: false,
      title: c.title || "New Chat",
    }));
    const listB = (indraConversations || []).map((c) => ({
      ...c,
      isIndraVoice: true,
      title: c.title || "Voice Session",
    }));

    const seen = new Set<string>();
    const combined: Array<Conversation & { isIndraVoice: boolean }> = [];
    for (const item of [...listA, ...listB]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }

    if (!searchQuery.trim()) return combined;
    const q = searchQuery.toLowerCase();
    return combined.filter((c) => (c.title || "").toLowerCase().includes(q));
  }, [conversations, indraConversations, searchQuery]);

  // Modern Expanded Sidebar Content (268px)
  const expandedSidebarContent = (
    <div className="neural-sidebar-panel">
      {/* 1. Top Action Row: New Chat + Collapse */}
      <div className="flex items-center gap-2">
        <button
          onClick={onCreateChat}
          className="new-chat-btn"
          aria-label="Create new chat"
        >
          <div className="new-chat-shimmer" />
          <Plus size={16} className="new-chat-plus-icon shrink-0" />
          <span>New Chat</span>
        </button>

        {onToggleCollapse && (
          <button
            onClick={onToggleCollapse}
            title="Collapse sidebar (Ctrl+B)"
            aria-label="Collapse sidebar"
            className="sidebar-collapse-btn"
          >
            <PanelLeftClose size={17} />
          </button>
        )}

        {/* Mobile close button */}
        <button
          onClick={onCloseMobile}
          className="md:hidden sidebar-collapse-btn"
          aria-label="Close drawer"
        >
          <X size={17} />
        </button>
      </div>

      {/* 2. Search chats with Ctrl+K keycap */}
      <div className="sidebar-search-box">
        <Search size={15} className="sidebar-search-icon" aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search chats"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="sidebar-search-input"
          aria-label="Search chats"
        />
        <kbd className="sidebar-search-kbd">Ctrl K</kbd>
      </div>

      {/* 3. Navigation Sections (Fixed) */}
      <div className="mt-3.5 space-y-3.5">
        {/* AGENTS Section */}
        <div>
          <div className="sidebar-section-header mb-1">
            <span>AGENTS</span>
          </div>
          <nav aria-label="Agents" className="space-y-0.5">
            {AGENT_ITEMS.map((item, index) => {
              const isSelected = activeAgent === item.id;
              const { Icon } = item;
              const isWorking = isAgentWorking(item.id);

              return (
                <button
                  key={item.id}
                  onClick={() => onSelectAgent(item.id)}
                  onMouseEnter={() => onHoverAgent?.(item.id)}
                  onFocus={() => onHoverAgent?.(item.id)}
                  className={`it ${isSelected ? 'on' : ''}`}
                  style={
                    {
                      '--c': item.color,
                      '--i': index,
                    } as React.CSSProperties
                  }
                  aria-current={isSelected ? 'page' : undefined}
                >
                  <span className="ic">
                    <Icon size={17} active={isSelected} />
                    {isWorking && <span className="dot green" />}
                  </span>

                  <span className="truncate">{item.label}</span>

                  {item.badge && (
                    <span className="home-badge">{item.badge}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* FEATURES Section */}
        <div>
          <div className="sidebar-section-header mb-1">
            <span>FEATURES</span>
          </div>
          <nav aria-label="Features" className="space-y-0.5">
            {FEATURE_ITEMS.map((item, index) => {
              const isSelected = activeFeature === item.id;
              const { Icon } = item;
              const isWorking = isFeatureWorking(item.id);

              return (
                <button
                  key={item.id}
                  onClick={() => onSelectFeature(item.id)}
                  className={`it ${isSelected ? 'on' : ''}`}
                  style={
                    {
                      '--c': item.color,
                      '--i': index + AGAGENT_ITEMS_LENGTH,
                    } as React.CSSProperties
                  }
                  aria-current={isSelected ? 'page' : undefined}
                >
                  <span className="ic">
                    <Icon size={17} />
                    {isWorking && <span className="dot red" />}
                  </span>

                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
            {onOpenSettings && (
              <button
                onClick={onOpenSettings}
                className="it"
                style={{ '--c': '#5B3DF5', '--i': AGAGENT_ITEMS_LENGTH + FEATURE_ITEMS.length } as React.CSSProperties}
              >
                <span className="ic">
                  <Settings size={16} />
                </span>
                <span className="truncate">LLM &amp; API Settings</span>
              </button>
            )}
          </nav>
        </div>
      </div>

      {/* 4. Gradient Divider */}
      <div className="sidebar-gradient-divider my-2" />

      {/* 5. Scrollable Chat Groups Area */}
      <div className="sidebar-chats-container flex-1 space-y-2.5">
        {/* INDRA Chat Group */}
        <div className="chat-group" data-open={indraExpanded}>
          <button
            onClick={() => setIndraExpanded(prev => !prev)}
            className="chat-group-summary"
            aria-expanded={indraExpanded}
            aria-label="Toggle INDRA chats"
          >
            <div className="flex items-center gap-1.5">
              <ChevronDown
                size={13}
                className="chat-chevron"
                style={{
                  transform: indraExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                }}
              />
              <span className="text-[11px] font-semibold tracking-[0.08em] text-[#2A2640]">
                INDRA
              </span>
            </div>
            <span className="chat-count-pill">{filteredIndraChats.length}</span>
          </button>

          {indraExpanded && (
            <div className="mt-1 space-y-0.5 pl-2 border-l border-[#E3E1EE] ml-3">
              {filteredIndraChats.length > 0 ? (
                filteredIndraChats.map((item, idx) => {
                  const isActive = activeConversationId === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelectChat(item.id)}
                      className={`chat-row ${isActive ? 'is-active' : ''}`}
                      style={{ '--i': idx } as React.CSSProperties}
                      title={item.title || "Chat Session"}
                    >
                      <MessageSquare size={14} className="chat-row-icon" />
                      <span className="chat-row-text">{item.title || "Chat Session"}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (item.isIndraVoice) {
                            onDeleteIndraChat(item.id);
                          } else {
                            onDeleteChat(item.id);
                          }
                        }}
                        className="chat-delete-btn"
                        title="Delete chat"
                        aria-label={`Delete chat ${item.title || 'Chat Session'}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="text-[12px] text-[#6B6780]/70 italic py-1 px-2">
                  No chats found
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // Modern Collapsed Rail Content (56px)
  const collapsedSidebarContent = (
    <div className="neural-sidebar-panel-collapsed">
      {/* Top Controls */}
      <div className="flex flex-col items-center gap-2 w-full">
        {onToggleCollapse && (
          <button
            onClick={onToggleCollapse}
            title="Expand sidebar (Ctrl+B)"
            aria-label="Expand sidebar"
            className="w-10 h-10 rounded-xl hover:bg-[#F1EEFF] text-[#6B6780] hover:text-[#5B3DF5] flex items-center justify-center transition-colors"
          >
            <PanelLeftOpen size={17} />
          </button>
        )}

        <button
          onClick={onCreateChat}
          title="New Chat"
          aria-label="New Chat"
          className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#6B4BFF] to-[#5233EA] text-white flex items-center justify-center shadow-md shadow-[#5B3DF5]/30 hover:shadow-lg hover:shadow-[#5B3DF5]/40 transition-all active:scale-95"
        >
          <Plus size={17} />
        </button>

        <div className="w-6 h-[1px] bg-[#E3E1EE] my-1" />

        {/* Agents Vertical Stack */}
        <div className="flex flex-col items-center gap-1.5 w-full">
          {AGENT_ITEMS.map((item) => {
            const isSelected = activeAgent === item.id;
            const { Icon } = item;
            const isWorking = isAgentWorking(item.id);

            return (
              <button
                key={item.id}
                onClick={() => onSelectAgent(item.id)}
                onMouseEnter={() => onHoverAgent?.(item.id)}
                onFocus={() => onHoverAgent?.(item.id)}
                title={`${item.label}${item.badge ? ' (Home)' : ''}`}
                aria-label={item.label}
                className="relative p-0.5 rounded-xl transition-transform active:scale-95"
                style={{ '--c': item.color } as React.CSSProperties}
              >
                <span className={`ic ${isSelected ? '!bg-gradient-to-br !from-[#7C5CFF] !to-[#4F31E0] !text-white !border-transparent animate-pulse' : ''}`}>
                  <Icon size={17} active={isSelected} />
                  {isWorking && <span className="dot green" />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="w-6 h-[1px] bg-[#E3E1EE] my-1" />

        {/* Features Vertical Stack */}
        <div className="flex flex-col items-center gap-1.5 w-full">
          {FEATURE_ITEMS.map((item) => {
            const isSelected = activeFeature === item.id;
            const { Icon } = item;
            const isWorking = isFeatureWorking(item.id);

            return (
              <button
                key={item.id}
                onClick={() => onSelectFeature(item.id)}
                title={item.label}
                aria-label={item.label}
                className="relative p-0.5 rounded-xl transition-transform active:scale-95"
                style={{ '--c': item.color } as React.CSSProperties}
              >
                <span className={`ic ${isSelected ? '!bg-gradient-to-br !from-[#7C5CFF] !to-[#4F31E0] !text-white !border-transparent animate-pulse' : ''}`}>
                  <Icon size={17} />
                  {isWorking && <span className="dot red" />}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom settings & expand shortcut */}
      <div className="pt-2 text-center w-full flex flex-col items-center gap-1.5">
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            title="LLM Providers & API Settings"
            aria-label="LLM Providers & API Settings"
            className="w-8 h-8 rounded-lg hover:bg-[#F1EEFF] text-[#6B6780] hover:text-[#5B3DF5] flex items-center justify-center mx-auto transition-colors"
          >
            <Settings size={15} />
          </button>
        )}
        {onToggleCollapse && (
          <button
            onClick={onToggleCollapse}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            className="w-8 h-8 rounded-lg hover:bg-[#F5F4FA] text-[#6B6780] hover:text-[#5B3DF5] flex items-center justify-center mx-auto transition-colors"
          >
            <PanelLeftOpen size={15} />
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Persistent Borderless Sidebar */}
      <aside
        className={`hidden md:block fixed left-3 top-[58px] bottom-3 z-40 transition-all duration-300 ${
          isCollapsed ? "w-[56px]" : "w-[268px]"
        }`}
      >
        {isCollapsed ? collapsedSidebarContent : expandedSidebarContent}
      </aside>

      {/* Mobile Slide-out Drawer (<820px) */}
      {isOpenMobile && (
        <div className="md:hidden fixed inset-0 z-[1100] flex">
          <div
            className="fixed inset-0 bg-black/30 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 m-3 h-[calc(100%-24px)] animate-in slide-in-from-left duration-200">
            <div className="neural-sidebar-mobile-drawer">
              {expandedSidebarContent}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const AGAGENT_ITEMS_LENGTH = AGENT_ITEMS.length;
