import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { motion, AnimatePresence, Variants } from 'framer-motion';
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
import RiskEngineCard from './Trading/RiskEngineCard';
import SystemHealthCard from './Trading/SystemHealthCard';
import TradeHistory from './Trading/TradeHistory';
import EquityCurveChart from './Trading/EquityCurveChart';
import StrategyHeatmap from './Trading/StrategyHeatmap';
import TradeJournal from './Trading/TradeJournal';
import IntelligencePanel from './Trading/IntelligencePanel';
import TradingChat from './Trading/TradingChat';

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
  const [activeTab, setActiveTab] = useState<RightTabId>('SYSTEM');
  const [activeTool, setActiveTool] = useState<DrawingTool>('cursor');
  const [isMagnet, setIsMagnet] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [chartLayout, setChartLayout] = useState<'split' | 'stacked'>('split');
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

  // Connect WebSocket on mount
  useEffect(() => {
    connectWebSocket();
    fetchAll();
    fetchCandles();
    fetchIndicators();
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
    <div className={`fixed top-[64px] bottom-4 right-4 z-[30] neural-bg flex flex-col overflow-hidden text-[#16151f] select-none font-sans rounded-[22px] border border-[rgba(22,21,40,0.08)] shadow-glass transition-all duration-300 ${
      isSidebarCollapsed ? 'left-4 md:left-[84px]' : 'left-4 md:left-[296px]'
    }`}>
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
        className="flex-1 flex flex-col gap-3 p-4 overflow-y-auto overflow-x-hidden min-h-0"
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

        {/* 2. KPI Row (6 Glass Cards) */}
        <motion.div variants={itemVariants}>
          <KpiCardRow />
        </motion.div>

        {/* 3. AI Prediction Strip */}
        <motion.div variants={itemVariants}>
          <AiPredictionStrip />
        </motion.div>

        {/* 4. Main Grid: Drawing Rail (44px) | Chart Panels | Right Panel (340px) */}
        <motion.div
          variants={itemVariants}
          className="flex-1 flex flex-col lg:flex-row gap-3 min-h-[460px] max-lg:min-h-0"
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

          {/* Center Chart Panels */}
          <div className="flex-1 flex flex-col md:flex-row gap-3 min-w-0 min-h-[380px]">
            {/* Chart 1: AI Machine Learning */}
            <ChartPanel
              panelId="ML"
              title="AI machine learning"
              badge={`LSTM · ${selectedTimeframe}`}
              mode="ML"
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

            {/* Chart 2: Bollinger Bands (Visible in 'split' mode or stacked) */}
            {chartLayout === 'split' && (
              <ChartPanel
                panelId="BB"
                title="Bollinger bands"
                badge="20 · 2σ"
                mode="BB"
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
            )}
          </div>

          {/* Right Panel (340px) */}
          <aside className="w-full lg:w-[340px] shrink-0 glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass flex flex-col gap-3 min-h-[420px] max-h-[640px] overflow-hidden">
            {/* Tabs Header */}
            <RightPanelTabs activeTab={activeTab} onSelectTab={setActiveTab} />

            {/* Tab Pane Content */}
            <div className="flex-1 overflow-y-auto custom-scrollbar pr-1 flex flex-col gap-3">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.2 }}
                  className="w-full h-full flex flex-col gap-3"
                >
                  {activeTab === 'SYSTEM' && (
                    <>
                      <RiskEngineCard />
                      <SystemHealthCard />
                    </>
                  )}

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

                  {activeTab === 'CHAT' && <TradingChat />}
                </motion.div>
              </AnimatePresence>
            </div>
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
