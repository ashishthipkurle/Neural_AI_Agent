import React from 'react';
import {
  List,
  Layers,
  LayoutList,
  History,
  AlignEndHorizontal,
  Ruler,
  Crosshair,
} from 'lucide-react';

export type RightTabId =
  | 'WATCHLIST'
  | 'POSITIONS'
  | 'ORDERS'
  | 'INTELLIGENCE'
  | 'JOURNAL'
  | 'PERFORMANCE'
  | 'HISTORY';

interface RightPanelTabsProps {
  activeTab: RightTabId;
  onSelectTab: (tab: RightTabId) => void;
}

interface TabConfig {
  id: RightTabId;
  label: string;
  title: string;
  icon: React.ReactNode;
}

export default function RightPanelTabs({ activeTab, onSelectTab }: RightPanelTabsProps) {
  const tabs: TabConfig[] = [
    { id: 'WATCHLIST', label: 'Watch', title: 'Watchlist & Quick Search', icon: <List size={12} /> },
    { id: 'POSITIONS', label: 'Pos', title: 'Open Positions', icon: <Layers size={12} /> },
    { id: 'ORDERS', label: 'Orders', title: 'Orders & Manual Trade', icon: <LayoutList size={12} /> },
    { id: 'INTELLIGENCE', label: 'Intel', title: 'Brier, Confluence, ML, Risk & System Intel', icon: <Crosshair size={12} /> },
    { id: 'JOURNAL', label: 'Journal', title: 'Trade Journal & Lessons', icon: <Ruler size={12} /> },
    { id: 'PERFORMANCE', label: 'Perf', title: 'Equity Curve & Heatmap', icon: <AlignEndHorizontal size={12} /> },
    { id: 'HISTORY', label: 'History', title: 'Closed Trade History', icon: <History size={12} /> },
  ];

  return (
    <div
      role="tablist"
      aria-label="Trading terminal panels"
      className="grid grid-cols-7 gap-0.5 p-1 rounded-[13px] bg-slate-100/80 border border-[rgba(22,21,40,0.06)] select-none shrink-0"
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            title={tab.title}
            aria-selected={isActive}
            onClick={() => onSelectTab(tab.id)}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-0.5 text-[9.5px] font-sans rounded-[9px] transition-all whitespace-nowrap ${
              isActive
                ? 'bg-[#0369a1] text-white font-semibold shadow-xs'
                : 'text-[#5b596e] hover:text-[#16151f] hover:bg-white/80'
            }`}
          >
            {tab.icon}
            <span className="leading-none">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
