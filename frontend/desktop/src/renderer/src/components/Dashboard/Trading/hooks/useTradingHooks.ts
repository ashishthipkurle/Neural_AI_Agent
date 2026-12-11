import { useMemo, useState, useEffect } from 'react';
import { useTradingStore, CandleData, Signal, PortfolioState, RiskState, SystemStatus, IndicatorData } from '../../../../store/tradingStore';

export function useCandles() {
  const {
    candles,
    selectedSymbol,
    selectedTimeframe,
    symbols,
    market,
    loading,
    error,
    setSymbol,
    setTimeframe,
    setMarket,
    fetchCandles,
  } = useTradingStore();

  const lastCandle = useMemo(() => {
    if (!candles || candles.length === 0) return null;
    return candles[candles.length - 1];
  }, [candles]);

  const prevCandle = useMemo(() => {
    if (!candles || candles.length < 2) return null;
    return candles[candles.length - 2];
  }, [candles]);

  const priceStats = useMemo(() => {
    if (!lastCandle) {
      return { price: 0, change: 0, changePct: 0, isPositive: true };
    }
    const price = lastCandle.close;
    const base = prevCandle ? prevCandle.close : lastCandle.open;
    const change = price - base;
    const changePct = base > 0 ? (change / base) * 100 : 0;
    return {
      price,
      change,
      changePct,
      isPositive: change >= 0,
    };
  }, [lastCandle, prevCandle]);

  return {
    candles,
    selectedSymbol,
    selectedTimeframe,
    symbols,
    market,
    loading,
    error,
    lastCandle,
    priceStats,
    setSymbol,
    setTimeframe,
    setMarket,
    fetchCandles,
  };
}

export function useAiPrediction() {
  const indicators = useTradingStore((s) => s.indicators);
  const ml = indicators?.ml_prediction;
  const chartVision = indicators?.chart_vision ?? null;
  const confluence = indicators?.confluence ?? chartVision?.confluence ?? null;

  return useMemo(() => {
    const hasVision = Boolean(chartVision?.available);
    const hasConfluence = Boolean(confluence?.available);
    if (!ml) {
      const actionable = Boolean(confluence?.available && confluence?.recommended_action !== 'HOLD');
      return {
        hasPrediction: false,
        hasVision,
        hasConfluence,
        chartVision,
        confluence,
        direction: 'UP' as const,
        confidence: hasConfluence && confluence ? confluence.confluence_score : 0,
        accuracy: 0,
        entryPrice: actionable ? (confluence?.entry_price || 0) : 0,
        targetPrice: actionable ? (confluence?.target_price || 0) : 0,
        stopPrice: actionable ? (confluence?.stop_price || 0) : 0,
        isBullish: (confluence?.recommended_action || chartVision?.dominant_signal) === 'BUY',
      };
    }

    const blendedConfidence = hasConfluence && confluence
      ? Number(((ml.confidence * 0.35) + (confluence.confluence_score * 0.65)).toFixed(3))
      : ml.confidence;

    return {
      hasPrediction: ml.confidence > 0.5,
      hasVision,
      hasConfluence,
      chartVision,
      confluence,
      direction: ml.direction,
      confidence: blendedConfidence,
      accuracy: ml.model_accuracy || 0.68,
      entryPrice: ml.entry_price || confluence?.entry_price || 0,
      targetPrice: ml.target_price || confluence?.target_price || 0,
      stopPrice: ml.stop_price || confluence?.stop_price || 0,
      isBullish: hasConfluence && confluence
        ? confluence.recommended_action === 'BUY'
        : ml.direction === 'UP',
      topFeatures: ml.top_features || [],
    };
  }, [ml, chartVision, confluence]);
}

export function useRiskState() {
  const risk = useTradingStore((s) => s.riskState);
  const portfolio = useTradingStore((s) => s.portfolio);
  const tradeStats = useTradingStore((s) => s.tradeStats);
  const indicators = useTradingStore((s) => s.indicators);
  const activeSignals = useTradingStore((s) => s.activeSignals);

  return useMemo(() => {
    const mode = (risk?.mode || portfolio?.risk_mode || 'NORMAL').toUpperCase();
    const currentDrawdown = risk?.drawdown_pct ?? portfolio?.drawdown_pct ?? 0;
    const maxDrawdown = 0.20;
    const killSwitchActive = Boolean(risk?.kill_switch_active);
    const killSwitchReason = risk?.kill_switch_reason || null;
    const brokerConnected = Boolean(risk?.broker_connected || portfolio?.broker_live);
    const circuitBreakerOpen = Boolean(risk?.circuit_breaker?.is_open);
    const circuitBreakerFails = risk?.circuit_breaker?.failures || 0;

    // Derive R multiplier cleanly from live closed trades or active ML prediction risk/reward
    const ml = indicators?.ml_prediction;
    const mlRR = ml && ml.entry_price && ml.stop_price && ml.target_price && Math.abs(ml.entry_price - ml.stop_price) > 0
      ? Math.abs(ml.target_price - ml.entry_price) / Math.abs(ml.entry_price - ml.stop_price)
      : 0;
    const rMultiplier = (tradeStats?.total ?? 0) > 0 ? Number(tradeStats.avg_r || 0) : Number(mlRR.toFixed(2));

    const exposurePct = portfolio && portfolio.total_equity > 0
      ? Math.max(0, Math.min(1, (portfolio.total_equity - portfolio.cash_balance) / portfolio.total_equity))
      : 0;

    const signalConfs = (activeSignals || []).map((s) => s.confidence).filter((c) => typeof c === 'number' && c > 0);
    const confidenceAvg = signalConfs.length > 0
      ? signalConfs.reduce((a, b) => a + b, 0) / signalConfs.length
      : (ml?.confidence ?? 0);

    const atrArr = indicators?.atr || [];
    let atrPercentile = 0;
    if (atrArr.length >= 2) {
      const latestAtr = atrArr[atrArr.length - 1];
      const belowCount = atrArr.filter((v) => v <= latestAtr).length;
      atrPercentile = Math.round((belowCount / atrArr.length) * 100);
    }

    return {
      mode,
      currentDrawdown,
      maxDrawdown,
      killSwitchActive,
      killSwitchReason,
      brokerConnected,
      circuitBreakerOpen,
      circuitBreakerFails,
      rMultiplier,
      exposurePct,
      confidenceAvg,
      atrPercentile,
      isNormal: mode === 'NORMAL' && !killSwitchActive,
      isCaution: mode === 'DEFENSIVE',
      isHalted: mode === 'HALTED' || killSwitchActive,
    };
  }, [risk, portfolio, tradeStats, indicators, activeSignals]);
}

export function useSystemHealth() {
  const system = useTradingStore((s) => s.systemStatus);
  const risk = useTradingStore((s) => s.riskState);
  const lastUpdate = useTradingStore((s) => s.lastUpdate);
  const wsConnected = useTradingStore((s) => s.wsConnected);

  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const secondsAgo = lastUpdate > 0 ? Math.max(0, Math.round((now - lastUpdate) / 1000)) : 0;
  const isStale = secondsAgo > 30;

  return {
    running: Boolean(system?.running || wsConnected),
    mode: system?.mode?.toUpperCase() || 'PAPER',
    market: system?.market || 'USA',
    barCounter: system?.bar_counter || 0,
    brokerConnected: Boolean(risk?.broker_connected),
    killSwitchSafe: !risk?.kill_switch_active,
    circuitBreakerClosed: !risk?.circuit_breaker?.is_open,
    secondsAgo,
    isStale,
    wsConnected,
  };
}

