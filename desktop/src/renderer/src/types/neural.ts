export type AIState = "idle" | "listening" | "thinking" | "working" | "speaking";

export type AgentId =
  | "general"
  | "trading"
  | "hacking"
  | "coding"
  | "computer_control"
  | "workflow"
  | "content_creator";

export type FeatureId =
  | "live_camera"
  | "surveillance"
  | "system_analysis"
  | "dashboard";

export interface AgentInfo {
  id: AgentId;
  name: string;
  accent: [number, number, number];
  suggestions: [string, string];
  isHome?: boolean;
}

export interface FeatureInfo {
  id: FeatureId;
  name: string;
  accent: [number, number, number];
}

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  image?: string;
  kind?: "trace" | "indicator" | "system";
}

export interface Conversation {
  id: string;
  title: string;
  created_at?: string;
  updated_at?: string;
  message_count?: number;
  timestamp?: string;
}

export interface SystemStats {
  cpu: number;
  latency: number;
  clock: string;
}

export interface Metrics {
  tps: number;
  contextUsed: number;
  ttft: number;
  totalLatency: number;
  vramUsage: number[];
}

/**
 * Calculates darker variant of accent: each channel * 0.62
 * Used for text, icons, and solid fills to guarantee high contrast on light backgrounds.
 */
export function getDarkAccent(rgb: [number, number, number]): [number, number, number] {
  return [
    Math.round(rgb[0] * 0.62),
    Math.round(rgb[1] * 0.62),
    Math.round(rgb[2] * 0.62),
  ];
}

/**
 * Calculates globe dark accent: each channel * 0.56 per specification
 */
export function getGlobeDarkAccent(rgb: [number, number, number]): [number, number, number] {
  return [
    Math.round(rgb[0] * 0.56),
    Math.round(rgb[1] * 0.56),
    Math.round(rgb[2] * 0.56),
  ];
}

export const AGENTS: Record<AgentId, AgentInfo> = {
  general: {
    id: "general",
    name: "Indra",
    accent: [45, 212, 191], // 45, 212, 191 (default, "Home" badge)
    suggestions: [
      "Summarize recent project updates",
      "What tasks need my attention today?",
    ],
    isHome: true,
  },
  trading: {
    id: "trading",
    name: "Kubera",
    accent: [56, 189, 248],
    suggestions: [
      "Analyze recent market volatility",
      "Check active trading portfolio risks",
    ],
  },
  hacking: {
    id: "hacking",
    name: "Vajra",
    accent: [251, 113, 133],
    suggestions: [
      "Scan local network for exposed ports",
      "Run automated vulnerability audit",
    ],
  },
  coding: {
    id: "coding",
    name: "Shilpi",
    accent: [167, 139, 250],
    suggestions: [
      "Scaffold a high-performance component",
      "Review unified diffs for potential bugs",
    ],
  },
  computer_control: {
    id: "computer_control",
    name: "Vayu",
    accent: [251, 146, 60],
    suggestions: [
      "Open workspace terminal session",
      "Inspect current active window and screen",
    ],
  },
  workflow: {
    id: "workflow",
    name: "Setu",
    accent: [250, 204, 21],
    suggestions: [
      "Automate multi-agent pipeline routine",
      "Schedule recurring system health report",
    ],
  },
  content_creator: {
    id: "content_creator",
    name: "Vani",
    accent: [244, 114, 182],
    suggestions: [
      "Draft clean product release announcement",
      "Format technical documentation outline",
    ],
  },
};

export const FEATURES: Record<FeatureId, FeatureInfo> = {
  live_camera: {
    id: "live_camera",
    name: "Live Camera",
    accent: [96, 165, 250],
  },
  surveillance: {
    id: "surveillance",
    name: "Surveillance CCTV",
    accent: [248, 113, 113],
  },
  system_analysis: {
    id: "system_analysis",
    name: "System Analysis",
    accent: [74, 222, 128],
  },
  dashboard: {
    id: "dashboard",
    name: "Dashboard",
    accent: [203, 213, 225],
  },
};

const loggedUnknownStates = new Set<string>();

export function normalizeState(s: string): AIState {
  const lower = String(s || "").toLowerCase().trim();
  if (
    lower === "listening" ||
    lower === "wake_detected" ||
    lower === "recording" ||
    lower === "capturing" ||
    lower === "voice_active"
  ) {
    return "listening";
  }
  if (lower === "thinking" || lower === "processing" || lower === "generating") {
    return "thinking";
  }
  if (
    lower === "working" ||
    lower === "tool_running" ||
    lower === "browsing" ||
    lower === "loading" ||
    lower === "executing"
  ) {
    return "working";
  }
  if (
    lower === "speaking" ||
    lower === "tts_playing" ||
    lower === "playing" ||
    lower === "responding" ||
    lower === "streaming"
  ) {
    return "speaking";
  }
  if (lower && lower !== "idle" && !loggedUnknownStates.has(lower)) {
    loggedUnknownStates.add(lower);
    console.warn(`[ai-state] Unknown state: "${s}", falling back to "idle"`);
  }
  return "idle";
}
