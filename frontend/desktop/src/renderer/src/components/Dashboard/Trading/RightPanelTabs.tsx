import React from 'react';
import {
  List,
  Layers,
  LayoutList,
  History,
  AlignEndHorizontal,
  Ruler,
  Crosshair,
  MessageSquare,
  Shield,
} from 'lucide-react';

export type RightTabId =
  | 'WATCHLIST'
  | 'POSITIONS'
  | 'ORDERS'
  | 'HISTORY'
  | 'PERFORMANCE'
  | 'JOURNAL'
  | 'INTELLIGENCE'
  | 'CHAT'
  | 'SYSTEM';

interface RightPanelTabsProps {
  activeTab: RightTabId;
  onSelectTab: (tab: RightTabId) => void;
}

interface TabConfig {
  id: RightTabId;
  label: string;
  icon: React.ReactNode;
}

export default function RightPanelTabs({ activeTab, onSelectTab }: RightPanelTabsProps) {
  const tabs: TabConfig[] = [
    { id: 'WATCHLIST', label: 'Watchlist', icon: <List size={13} /> },
    { id: 'POSITIONS', label: 'Positions', icon: <Layers size={13} /> },
    { id: 'ORDERS', label: 'Orders', icon: <LayoutList size={13} /> },
    { id: 'HISTORY', label: 'History', icon: <History size={13} /> },
    { id: 'PERFORMANCE', label: 'Perf', icon: <AlignEndHorizontal size={13} /> },
    { id: 'JOURNAL', label: 'Journal', icon: <Ruler size={13} /> },
    { id: 'INTELLIGENCE', label: 'Intel', icon: <Crosshair size={13} /> },
    { id: 'CHAT', label: 'AI Chat', icon: <MessageSquare size={13} /> },
    { id: 'SYSTEM', label: 'System', icon: <Shield size={13} /> },
  ];

  return (
    <div
      role="tablist"
      aria-label="Trading terminal panels"
      className="flex flex-wrap items-center gap-1 pb-2 border-b border-[rgba(22,21,40,0.08)] select-none shrink-0"
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onSelectTab(tab.id)}
            className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-sans rounded-full transition-all whitespace-nowrap ${
              isActive
                ? 'bg-[#0369a1] text-white font-medium shadow-xs'
                : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-white/70'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

