import React from "react";
import { ArrowUpRight } from "lucide-react";
import type { AgentId } from "../types/neural";
import { AGENTS, getDarkAccent } from "../types/neural";

interface SuggestionChipsProps {
  activeAgent: AgentId;
  onSelectSuggestion: (text: string) => void;
  visible?: boolean;
}

export default function SuggestionChips({
  activeAgent,
  onSelectSuggestion,
  visible = true,
}: SuggestionChipsProps) {
  if (!visible) return null;

  const agent = AGENTS[activeAgent] || AGENTS.general;
  const darkRgb = getDarkAccent(agent.accent);

  return (
    <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5 max-w-xl mx-auto px-4 animate-in fade-in slide-in-from-bottom-2 duration-400">
      {agent.suggestions.map((suggestion, index) => (
        <button
          key={`${activeAgent}-${index}`}
          onClick={() => onSelectSuggestion(suggestion)}
          className="group flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs text-[#16151f]/90 bg-white/70 hover:bg-white border border-[rgba(22,21,40,0.08)] hover:border-[rgba(22,21,40,0.18)] shadow-sm hover:shadow transition-all duration-200 active:scale-[0.98]"
          style={{
            borderColor: undefined,
          }}
        >
          <span className="font-normal text-[#16151f] tracking-normal">
            {suggestion}
          </span>
          <ArrowUpRight
            size={13}
            className="text-[#6d6b80] group-hover:text-accent-dark transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
            style={{ color: `rgb(${darkRgb.join(",")})` }}
          />
        </button>
      ))}
    </div>
  );
}

