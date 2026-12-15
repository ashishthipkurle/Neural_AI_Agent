import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { motion, AnimatePresence, Variants } from 'framer-motion';
import { ChevronDown, ChevronUp, Wallet } from 'lucide-react';
import { useTradingStore } from '../../store/tradingStore';

// Redesigned Components
import TerminalHeader from './Trading/TerminalHeader';
import KpiCardRow from './Trading/KpiCard';
import AiPredictionStrip from './Trading/AiPredictionStrip';
import DrawingRail from './Trading/DrawingRail';
import ChartPanel from './Trading/ChartPanel';
import RightPanelTabs, { RightTabId } from './Trading/RightPanelTabs';
import WatchlistPane from './Trading/WatchlistPane';
import PositionsPane from './Trading/PositionsPane';
import OrdersPane from './Trading/OrdersPane';
import TradeHistory from './Trading/TradeHistory';
import EquityCurveChart from './Trading/EquityCurveChart';
import StrategyHeatmap from './Trading/StrategyHeatmap';
import TradeJournal from './Trading/TradeJournal';
import IntelligencePanel from './Trading/IntelligencePanel';
import CopilotResearchCard from './Trading/CopilotResearchCard';

// Drawing Types and Storage
import { Drawing, DrawingTool } from './Trading/drawingTypes';
import {
  loadDrawingsFor,
  saveDrawingsFor,
  clearDrawingsFor,
} from './Trading/drawingStorage';

interface TradingTerminalProps {
  onClose: () => void;
  isSidebarCollapsed?: boolean;
  isActive?: boolean;
}

export default function TradingTerminal({ onClose, isSidebarCollapsed = false, isActive = true }: TradingTerminalProps) {
  const [activeTab, setActiveTab] = useState<RightTabId>('INTELLIGENCE');
  const [activeTool, setActiveTool] = useState<DrawingTool>('cursor');
  const [isMagnet, setIsMagnet] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [chartLayout, setChartLayout] = useState<'split' | 'stacked'>('split');
  const [showSidebarKpis, setShowSidebarKpis] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Drawings state per chart panel (ML and BB)
  const [panelDrawings, setPanelDrawings] = useState<Record<string, Drawing[]>>({
    ML: [],
    BB: [],
  });

  // Undo stack per chart panel
  const [undoStacks, setUndoStacks] = useState<Record<string, Drawing[][]>>({
    ML: [],
    BB: [],
  });

  const {
    candles,
    indicators,
    activeSignals,
    selectedSymbol,
    selectedTimeframe,
    market,
    portfolio,
    tradeHistory,
    tradeStats,
    loading,
    error,
    fetchAll,
    fetchCandles,
    fetchIndicators,
    connectWebSocket,
    disconnectWebSocket,
  } = useTradingStore();

  // Emit trading loading status and re-fit charts cleanly when switching back to Kubera
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'trading', isWorking: loading } }));
  }, [loading]);

  useEffect(() => {
    if (!isActive) return;
    const raf = window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => window.cancelAnimationFrame(raf);
  }, [isActive]);

  // Connect WebSocket on mount (fetchAll already loads candles, indicators, watchlist & intelligence)
  useEffect(() => {
    connectWebSocket();
    void fetchAll();
    return () => {
      disconnectWebSocket();
    };
  }, []);

  // Load drawings from persistent storage whenever symbol or timeframe changes
  useEffect(() => {
    const ml = loadDrawingsFor('ML', selectedSymbol, selectedTimeframe);
    const bb = loadDrawingsFor('BB', selectedSymbol, selectedTimeframe);
    setPanelDrawings({
      ML: ml,
      BB: bb,
    });
    setUndoStacks({
      ML: [],
      BB: [],
    });
  }, [selectedSymbol, selectedTimeframe]);

  // Toast notification helper with auto-dismiss
  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => {
      setToastMessage(null);
    }, 2500);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const handleRefresh = useCallback(async () => {
    await Promise.all([fetchAll(), fetchCandles(), fetchIndicators()]);
  }, [fetchAll, fetchCandles, fetchIndicators]);

  // Drawing operations per panel
  const handleAddDrawing = useCallback(
    (panelId: string, d: Drawing) => {
      setPanelDrawings((prev) => {
        const currentList = prev[panelId] || [];
        // Push previous state to undo stack
        setUndoStacks((uPrev) => ({
          ...uPrev,
          [panelId]: [...(uPrev[panelId] || []), currentList],
        }));
        const updated = [...currentList, d];
        saveDrawingsFor(panelId, selectedSymbol, selectedTimeframe, updated);
        return {
          ...prev,
          [panelId]: updated,
        };
      });
    },
    [selectedSymbol, selectedTimeframe]
  );

  const handleUpdateDrawing = useCallback(
    (panelId: string, d: Drawing) => {
      setPanelDrawings((prev) => {
        const currentList = prev[panelId] || [];
        const updated = currentList.map((item) => (item.id === d.id ? d : item));
        saveDrawingsFor(panelId, selectedSymbol, selectedTimeframe, updated);
        return {
          ...prev,
          [panelId]: updated,
        };
      });
    },
    [selectedSymbol, selectedTimeframe]
  );

  const handleDeleteDrawing = useCallback(
    (panelId: string, id: string) => {
      setPanelDrawings((prev) => {
        const currentList = prev[panelId] || [];
        setUndoStacks((uPrev) => ({
          ...uPrev,
          [panelId]: [...(uPrev[panelId] || []), currentList],
        }));
        const updated = currentList.filter((item) => item.id !== id);
        saveDrawingsFor(panelId, selectedSymbol, selectedTimeframe, updated);
        return {
          ...prev,
          [panelId]: updated,
        };
      });
    },
    [selectedSymbol, selectedTimeframe]
  );

  const handleUndo = useCallback(
    (panelId: string) => {
      setUndoStacks((uPrev) => {
        const stack = uPrev[panelId] || [];
        if (stack.length === 0) return uPrev;
        const previousState = stack[stack.length - 1];
        const newStack = stack.slice(0, -1);

        setPanelDrawings((prev) => {
          saveDrawingsFor(panelId, selectedSymbol, selectedTimeframe, previousState);
          return {
            ...prev,
            [panelId]: previousState,
          };
        });

        return {
          ...uPrev,
          [panelId]: newStack,
        };
      });
    },
    [selectedSymbol, selectedTimeframe]
  );

  const handleRemoveAll = useCallback(() => {
    const countML = clearDrawingsFor('ML', selectedSymbol, selectedTimeframe);
    const countBB = clearDrawingsFor('BB', selectedSymbol, selectedTimeframe);
    const total = countML + countBB;

    setPanelDrawings({
      ML: [],
      BB: [],
    });
    setUndoStacks({
      ML: [],
      BB: [],
    });
    showToast(`Removed all ${total} drawing${total === 1 ? '' : 's'} for ${selectedSymbol} (${selectedTimeframe})`);
  }, [selectedSymbol, selectedTimeframe, showToast]);

  // Compute live price stats
  const priceStats = useMemo(() => {
    if (!candles || candles.length === 0) {
      return { price: 0, change: 0, changePct: 0, isPositive: true };
    }
    const last = candles[candles.length - 1];
    const prev = candles.length > 1 ? candles[candles.length - 2] : null;
    const base = prev ? prev.close : last.open;
    const change = last.close - base;
    const changePct = base > 0 ? (change / base) * 100 : 0;
    return {
      price: last.close,
      change,
      changePct,
      isPositive: change >= 0,
    };
  }, [candles]);

  const prefersReducedMotion = useMemo(() => {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  const containerVariants: Variants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren: prefersReducedMotion ? 0 : 0.05,
      },
    },
  };

  const itemVariants: Variants = {
    hidden: { opacity: 0, y: prefersReducedMotion ? 0 : 12 },
    visible: {
      opacity: 1,
      y: 0,
      transition: {
        duration: prefersReducedMotion ? 0 : 0.7,
        ease: [0.2, 0.7, 0.2, 1] as [number, number, number, number],
      },
    },
  };

  return (
    <div className={`shilpi-floating-page shilpi-floating-page-surface ${
      isSidebarCollapsed ? 'is-sidebar-collapsed' : ''
    } z-[30] flex flex-col text-[#16151f] select-none font-sans`}>
      {/* 1. Header (56px) */}
      <TerminalHeader
        onClose={onClose}
        chartLayout={chartLayout}
        onToggleChartLayout={() => setChartLayout((l) => (l === 'split' ? 'stacked' : 'split'))}
        onRefresh={handleRefresh}
        isRefreshing={loading}
      />

      {/* Main Terminal Grid Container */}
      <motion.div
        variants={containerVariants}
        initial="hidden"
        animate="visible"
        className="flex-1 flex flex-col gap-2.5 p-3 overflow-y-auto overflow-x-hidden min-h-0"
      >
        {/* Error Alert Banner if any */}
        {error && (
          <motion.div
            variants={itemVariants}
            className="w-full px-4 py-2 rounded-[14px] bg-rose-50 border border-rose-200 text-rose-800 text-xs font-mono flex items-center justify-between shadow-xs"
          >
            <span>{error}</span>
            <span className="text-[10px] font-sans text-rose-500">Subtle inline notification</span>
          </motion.div>
        )}

        {/* 2. AI Prediction Strip (Charts gain full vertical height after moving KPIs to right panel) */}
        <motion.div variants={itemVariants}>
          <AiPredictionStrip />
        </motion.div>

        {/* 4. Main Grid: Drawing Rail (44px) | Chart Panels | Right Panel (340px) */}
        <motion.div
          variants={itemVariants}
          className="flex-1 flex flex-col lg:flex-row gap-3 lg:min-h-0 lg:overflow-hidden max-lg:min-h-0"
        >
          {/* Drawing Tools Rail (44px) */}
          <DrawingRail
            activeTool={activeTool}
            setActiveTool={setActiveTool}
            isMagnet={isMagnet}
            onToggleMagnet={() => setIsMagnet((v) => !v)}
            isLocked={isLocked}
            onToggleLocked={() => setIsLocked((v) => !v)}
            isHidden={isHidden}
            onToggleHidden={() => setIsHidden((v) => !v)}
            onRemoveAll={handleRemoveAll}
            onShowToast={showToast}
          />

          {/* Center Grid: Left = Full Kubera Vision | Right-Center = Top Half Bollinger + Bottom Half Terminal Panel */}
          <div className="flex-1 flex flex-col md:flex-row gap-3 min-w-0 min-h-[460px] lg:min-h-0 lg:h-full">
            {/* Left Chart Column: Kubera Vision (Full Height) */}
            <div className="flex-1 flex flex-col min-w-0 min-h-[320px] lg:min-h-0 lg:h-full">
              <ChartPanel
                panelId="ML"
                title="Kubera Vision"
                badge={`Drishti + Rekha · ${selectedTimeframe}`}
                mode="ML"
                isActive={isActive}
                seriesKey={`${selectedSymbol}|${selectedTimeframe}`}
                candles={candles}
                indicators={indicators}
                signals={activeSignals.filter((s) => s.asset === selectedSymbol)}
                activeTool={activeTool}
                setActiveTool={setActiveTool}
                isMagnet={isMagnet}
                isLocked={isLocked}
                isHidden={isHidden}
                drawings={panelDrawings.ML || []}
                onAddDrawing={(d) => handleAddDrawing('ML', d)}
                onUpdateDrawing={(d) => handleUpdateDrawing('ML', d)}
                onDeleteDrawing={(id) => handleDeleteDrawing('ML', id)}
                onUndo={() => handleUndo('ML')}
                onShowToast={showToast}
                priceStats={priceStats}
              />
            </div>

            {/* Right-Center Column: Top Half Bollinger Chart + Bottom Half Account/Tabs Inspector */}
            <div className="flex-1 flex flex-col gap-3 min-w-0 min-h-[460px] lg:min-h-0 lg:h-full">
              {chartLayout === 'split' && (
                <div className="flex-1 flex flex-col min-h-[210px] lg:min-h-0">
                  <ChartPanel
                    panelId="BB"
                    title="Bollinger bands"
                    badge="20 · 2σ"
                    mode="BB"
                    isActive={isActive}
                    seriesKey={`${selectedSymbol}|${selectedTimeframe}`}
                    candles={candles}
                    indicators={indicators}
                    signals={activeSignals.filter((s) => s.asset === selectedSymbol)}
                    activeTool={activeTool}
                    setActiveTool={setActiveTool}
                    isMagnet={isMagnet}
                    isLocked={isLocked}
                    isHidden={isHidden}
                    drawings={panelDrawings.BB || []}
                    onAddDrawing={(d) => handleAddDrawing('BB', d)}
                    onUpdateDrawing={(d) => handleUpdateDrawing('BB', d)}
                    onDeleteDrawing={(id) => handleDeleteDrawing('BB', id)}
                    onUndo={() => handleUndo('BB')}
                    onShowToast={showToast}
                    priceStats={priceStats}
                  />
                </div>
              )}

              {/* Bottom-Half Inspector Drawer (Account KPIs + Single-Row Tabs + Active Pane) */}
              <div className="flex-1 min-h-[220px] lg:min-h-0 glass-surface p-2.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass flex flex-col gap-2 overflow-hidden">
                <div className="shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowSidebarKpis((v) => !v)}
                    className="w-full flex items-center justify-between px-2 py-0.5 rounded-lg hover:bg-white/60 transition-colors text-[11px] font-sans text-[#6d6b80] mb-1"
                    title={showSidebarKpis ? 'Collapse account cards' : 'Expand account cards'}
                  >
                    <span className="flex items-center gap-1.5 font-medium text-[#16151f]">
                      <Wallet size={12} className="text-[#0369a1]" />
                      Account summary
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-[#6d6b80]">
                      {!showSidebarKpis && portfolio && (
                        <span>
                          {market === 'IND' ? '₹' : '$'}
                          {(portfolio.total_equity ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}
                          {' · '}
                          {(portfolio.total_pnl ?? 0) >= 0 ? '+' : '-'}
                          {market === 'IND' ? '₹' : '$'}
                          {Math.abs(portfolio.total_pnl ?? 0).toFixed(0)}
                        </span>
                      )}
                      {showSidebarKpis ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </span>
                  </button>
                  {showSidebarKpis && <KpiCardRow variant="sidebar" />}
                </div>

                <RightPanelTabs activeTab={activeTab} onSelectTab={setActiveTab} />

                <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-y-auto overscroll-contain custom-scrollbar pr-1">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={activeTab}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.2 }}
                      className="w-full flex flex-col gap-3 shrink-0"
                    >
                      {activeTab === 'WATCHLIST' && <WatchlistPane />}

                      {activeTab === 'POSITIONS' && <PositionsPane />}

                      {activeTab === 'ORDERS' && <OrdersPane />}

                      {activeTab === 'HISTORY' && (
                        <TradeHistory trades={tradeHistory} stats={tradeStats} />
                      )}

                      {activeTab === 'PERFORMANCE' && (
                        <div className="flex flex-col gap-3">
                          <EquityCurveChart className="h-[220px]" />
                          <StrategyHeatmap />
                        </div>
                      )}

                      {activeTab === 'JOURNAL' && <TradeJournal />}

                      {activeTab === 'INTELLIGENCE' && <IntelligencePanel />}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </div>

          {/* Right Edge Section (368-384px): Full-Height Copilot & Research Card */}
          <aside className="w-full lg:w-[368px] xl:w-[384px] lg:h-full lg:min-h-0 shrink-0 flex flex-col min-h-[420px] overflow-hidden">
            <CopilotResearchCard />
          </aside>
        </motion.div>
      </motion.div>

      {/* Floating Hint & Alert Toast */}
      {toastMessage && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[1000] px-4 py-2 rounded-full bg-white/95 backdrop-blur-md border border-[rgba(22,21,40,0.12)] shadow-glass text-xs font-sans font-medium text-[#16151f] flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-200">
          <div className="w-2 h-2 rounded-full bg-[#0ea5e9] animate-pulse" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
