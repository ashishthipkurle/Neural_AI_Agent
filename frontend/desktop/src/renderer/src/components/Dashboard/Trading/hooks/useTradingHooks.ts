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

export interface ResolvedChartProjection {
  hasData: boolean;
  isActionable: boolean;
  tradeAction: 'BUY' | 'SELL' | 'HOLD';
  leanAction: 'BUY' | 'SELL' | null;
  isBullish: boolean;
  confidence: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  rrRatio: number;
  lookforward: number;
  rawProbabilities?: { SELL: number; HOLD: number; BUY: number };
  source: 'confluence' | 'ml' | 'none';
}

function isValidBracket(side: 'BUY' | 'SELL', entry?: number, stop?: number, target?: number): boolean {
  if (
    typeof entry !== 'number' ||
    typeof stop !== 'number' ||
    typeof target !== 'number' ||
    !Number.isFinite(entry) ||
    !Number.isFinite(stop) ||
    !Number.isFinite(target) ||
    entry <= 0 ||
    stop <= 0 ||
    target <= 0
  ) {
    return false;
  }
  return side === 'BUY' ? stop < entry && target > entry : stop > entry && target < entry;
}

/**
 * Shared projection resolver used identically by AiPredictionStrip and CandleChart.
 * Keeps trade execution gating strictly honest (HOLD stays HOLD when thresholds aren't met)
 * while still exposing accurate directional lean, brackets, and forecast path.
 */
export function resolveChartProjection(indicators?: IndicatorData | null): ResolvedChartProjection {
  const ml = indicators?.ml_prediction ?? null;
  const chartVision = indicators?.chart_vision ?? null;
  const confluence = indicators?.confluence ?? chartVision?.confluence ?? null;

  const confActionable = Boolean(confluence?.available && confluence.recommended_action !== 'HOLD');
  const mlActionable = Boolean(ml && !ml.abstained && ml.action !== 'HOLD' && ml.confidence > 0.5);
  const mlSide: 'BUY' | 'SELL' | null = ml ? (ml.direction === 'UP' ? 'BUY' : 'SELL') : null;
  const confSide: 'BUY' | 'SELL' | null = confluence?.available
    ? confluence.candidate_direction === 'LONG'
      ? 'BUY'
      : confluence.candidate_direction === 'SHORT'
      ? 'SELL'
      : confluence.recommended_action === 'BUY' || confluence.recommended_action === 'SELL'
      ? confluence.recommended_action
      : null
    : null;

  const pBuy = ml?.raw_probabilities?.BUY ?? 0;
  const pSell = ml?.raw_probabilities?.SELL ?? 0;
  const mlEdge = Math.abs(pBuy - pSell);

  let leanAction: 'BUY' | 'SELL' | null = null;
  if (confActionable) {
    leanAction = confluence!.recommended_action === 'BUY' ? 'BUY' : 'SELL';
  } else if (mlActionable) {
    leanAction = ml!.action === 'BUY' ? 'BUY' : 'SELL';
  } else if (confSide && ((confluence?.edge_margin ?? 0) >= 0.04 || mlEdge < 0.015)) {
    leanAction = confSide;
  } else if (mlSide) {
    leanAction = mlSide;
  } else if (confSide) {
    leanAction = confSide;
  }

  let entryPrice = 0;
  let stopPrice = 0;
  let targetPrice = 0;
  let rrRatio = 0;
  let source: 'confluence' | 'ml' | 'none' = 'none';

  const tryConfluence = (side: 'BUY' | 'SELL') => {
    if (
      confluence?.available &&
      confSide === side &&
      isValidBracket(side, confluence.entry_price, confluence.stop_price, confluence.target_price)
    ) {
      entryPrice = confluence.entry_price!;
      stopPrice = confluence.stop_price!;
      targetPrice = confluence.target_price!;
      rrRatio = confluence.rr_ratio > 0
        ? confluence.rr_ratio
        : Number((Math.abs(targetPrice - entryPrice) / Math.max(Math.abs(entryPrice - stopPrice), 1e-9)).toFixed(2));
      source = 'confluence';
      return true;
    }
    return false;
  };

  const tryMl = (side: 'BUY' | 'SELL') => {
    if (ml && mlSide === side && isValidBracket(side, ml.entry_price, ml.stop_price, ml.target_price)) {
      entryPrice = ml.entry_price;
      stopPrice = ml.stop_price;
      targetPrice = ml.target_price;
      rrRatio = Number((Math.abs(targetPrice - entryPrice) / Math.max(Math.abs(entryPrice - stopPrice), 1e-9)).toFixed(2));
      source = 'ml';
      return true;
    }
    return false;
  };

  if (leanAction) {
    if (mlActionable && !confActionable) {
      if (!tryMl(leanAction)) tryConfluence(leanAction);
    } else {
      if (!tryConfluence(leanAction)) {
        if (!tryMl(leanAction) && mlSide && mlSide !== leanAction) {
          if (tryMl(mlSide)) {
            leanAction = mlSide;
          }
        }
      }
    }
  }

  const isActionable = confActionable || mlActionable;
  const tradeAction: 'BUY' | 'SELL' | 'HOLD' = confActionable
    ? (confluence!.recommended_action === 'BUY' ? 'BUY' : 'SELL')
    : mlActionable
    ? (ml!.action === 'BUY' ? 'BUY' : 'SELL')
    : 'HOLD';

  const confidence = mlActionable && confluence?.available
    ? Number(((ml!.confidence * 0.35) + (confluence.confluence_score * 0.65)).toFixed(3))
    : confluence?.available
    ? confluence.confluence_score
    : mlActionable
    ? ml!.confidence
    : ml
    ? Math.max(pBuy, pSell, ml.confidence)
    : 0.5;

  return {
    hasData: Boolean(ml || chartVision?.available || confluence?.available),
    isActionable,
    tradeAction,
    leanAction,
    isBullish: (leanAction || 'BUY') === 'BUY',
    confidence,
    entryPrice,
    stopPrice,
    targetPrice,
    rrRatio,
    lookforward: ml?.lookforward || 10,
    rawProbabilities: ml?.raw_probabilities,
    source,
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
    const proj = resolveChartProjection(indicators);

    if (!ml) {
      return {
        hasPrediction: proj.isActionable,
        abstained: !proj.isActionable,
        hasVision,
        hasConfluence,
        chartVision,
        confluence,
        direction: proj.isBullish ? ('UP' as const) : ('DOWN' as const),
        leanAction: proj.leanAction,
        confidence: hasConfluence && confluence ? confluence.confluence_score : 0,
        accuracy: 0,
        holdoutAccuracy: 0,
        setupPrecision: 0,
        directionalWinRate: 0,
        metaWinProbability: null as number | null,
        signalCoverage: 0,
        mlEngine: '',
        entryPrice: proj.entryPrice,
        targetPrice: proj.targetPrice,
        stopPrice: proj.stopPrice,
        rrRatio: proj.rrRatio,
        isBullish: proj.isBullish,
        rawProbabilities: undefined,
        topFeatures: [] as { name: string; importance: number }[],
      };
    }

    const abstained = Boolean(ml.abstained || ml.action === 'HOLD' || ml.confidence <= 0.5);
    const setupPrec = ml.setup_precision ?? 0;
    const dirWin = ml.directional_win_rate ?? 0;
    const holdoutAcc = ml.holdout_accuracy ?? ml.model_accuracy ?? 0;

    return {
      hasPrediction: !abstained,
      abstained,
      hasVision,
      hasConfluence,
      chartVision,
      confluence,
      direction: ml.direction,
      leanAction: proj.leanAction,
      confidence: proj.confidence,
      accuracy: (dirWin >= setupPrec && dirWin > 0 ? dirWin : (setupPrec > 0 ? setupPrec : ml.model_accuracy)) || 0,
      holdoutAccuracy: holdoutAcc,
      setupPrecision: setupPrec,
      directionalWinRate: dirWin,
      metaWinProbability: ml.meta_win_probability ?? null,
      signalCoverage: ml.signal_coverage ?? 0,
      mlEngine: ml.engine || '',
      entryPrice: proj.entryPrice,
      targetPrice: proj.targetPrice,
      stopPrice: proj.stopPrice,
      rrRatio: proj.rrRatio,
      isBullish: proj.isBullish,
      rawProbabilities: ml.raw_probabilities,
      topFeatures: ml.top_features || [],
    };
  }, [indicators, ml, chartVision, confluence]);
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
    const timer = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const secondsAgo = lastUpdate > 0 ? Math.max(0, Math.round((now - lastUpdate) / 1000)) : 0;
  const isStale = secondsAgo > 30;

  return {
    running: Boolean(system?.running),
    wsConnected,
    mode: system?.mode?.toUpperCase() || 'PAPER',
    market: system?.market || 'USA',
    barCounter: system?.bar_counter || 0,
    brokerConnected: Boolean(risk?.broker_connected),
    killSwitchSafe: !risk?.kill_switch_active,
    circuitBreakerClosed: !risk?.circuit_breaker?.is_open,
    secondsAgo,
    isStale,
  };
}

