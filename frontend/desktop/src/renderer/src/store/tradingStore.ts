import { create } from 'zustand';
import { BACKEND_PORT_CHANGED_EVENT, getBackendBaseUrl, getBackendWsBaseUrl } from '../lib/backendUrl';
import { AVAILABLE_MODELS, type ModelOption } from '../components/CodeEditor/codeAgentTypes';

// ══════════════════════════════════════════════════════════════
// TYPE DEFINITIONS
// ══════════════════════════════════════════════════════════════

export interface CandleData {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface Position {
    symbol: string;
    side: string;
    quantity: number;
    avg_entry_price: number;
    current_price: number;
    unrealized_pnl: number;
    book_type?: string;
    stop_price?: number;
    target_price?: number;
    strategy_name?: string;
}

export interface BookStats {
    allocation_pct: number;
    budget: number;
    invested: number;
    open_positions: number;
    max_positions: number;
    unrealized_pnl: number;
    closed_trades: number;
    win_rate: number;
    realized_pnl: number;
}

export interface DualBookSummary {
    book_mode: 'dual' | 'intraday' | 'long_term' | string;
    intraday_timeframe: string;
    index_bias?: {
        bias?: string;
        symbol?: string;
        change_pct?: number;
        vwap_pct?: number;
        reason?: string;
    };
    intraday?: BookStats;
    long_term?: BookStats;
}

export interface IntradayContextData {
    available: boolean;
    session_phase?: string;
    minutes_to_close?: number;
    vwap?: number;
    vwap_upper_1sd?: number;
    vwap_lower_1sd?: number;
    vwap_series?: number[];
    vwap_distance_atr?: number;
    pdh?: number;
    pdl?: number;
    pdc?: number;
    orb_high?: number;
    orb_low?: number;
    gap_pct?: number;
    rvol?: number;
    in_play?: boolean;
    in_play_score?: number;
    ema9?: number;
    ema20?: number;
    atr?: number;
    index_bias?: {
        bias?: string;
        symbol?: string;
        change_pct?: number;
        reason?: string;
    };
}

export interface LongTermThesis {
    symbol: string;
    market: string;
    growth_score: number;
    tech_score: number;
    fundamental_score: number;
    conviction: number;
    stance: 'ACCUMULATE' | 'HOLD' | 'AVOID' | string;
    horizon_months: number;
    ideal_buy_zone: string;
    invalidation_price: number;
    bull_case: string;
    bear_case: string;
    fundamentals?: Record<string, any>;
    thesis?: {
        llm_backed?: boolean;
        catalysts?: string[];
        risks?: string[];
        vision_summary?: string;
    };
    updated_at?: number;
}

export type LongTermCandidate = LongTermThesis;

export interface Signal {
    signal_id: string;
    asset: string;
    direction: string;
    entry_price: number;
    stop_price: number;
    target_price: number;
    state: string;
    confidence: number;
    strategy_name: string;
    created_at: number;
}

export interface TradeRecord {
    trade_id: string;
    symbol: string;
    direction: string;
    entry_price: number;
    exit_price: number;
    quantity: number;
    net_pnl: number;
    r_achieved: number;
    strategy_name: string;
    closed_at: number;
}

export interface OrderRecord {
    order_id: string;
    symbol: string;
    side: string;
    order_type: string;
    quantity: number;
    price: number;
    status: string;
    created_at: number;
}

export interface PortfolioState {
    status: string;
    mode: string;
    total_equity: number;
    cash_balance: number;
    buying_power: number;
    drawdown_pct: number;
    risk_mode: string;
    open_positions: number;
    total_trades: number;
    total_pnl: number;
    broker_live: boolean;
    positions: Position[];
    books?: DualBookSummary;
}

export interface RiskState {
    mode: string;
    kill_switch_active: boolean;
    kill_switch_reason: string;
    drawdown_pct: number;
    broker_connected: boolean;
    circuit_breaker: { is_open: boolean; failures: number };
}

export interface SystemStatus {
    running: boolean;
    mode: string;
    market: string;
    book_mode?: string;
    intraday_timeframe?: string;
    bar_counter: number;
    symbols: string[];
    broker: Record<string, any>;
    index_bias?: Record<string, any>;
    books?: DualBookSummary;
}

export interface ChartVisionDetection {
    label: string;
    confidence: number;
    bbox_xyxy: number[];
    center_norm: number[];
    price_low?: number;
    price_high?: number;
    price_mid?: number;
    bar_offset_from_end?: number;
    time?: number;
}

export interface ChartVisionClassifierData {
    available: boolean;
    backbone: string;
    pattern_label: string;
    pattern_confidence: number;
    signal_label: 'BUY' | 'HOLD' | 'SELL' | string;
    signal_confidence: number;
    signal_probabilities?: Record<string, number>;
}

export interface ChartVisionYoloData {
    available: boolean;
    model_weights?: string;
    imgsz?: number;
    detections: ChartVisionDetection[];
    patterns: string[];
    support_prices: number[];
    resistance_prices: number[];
}

export interface ConfluenceCheckItem {
    key: string;
    label: string;
    status: 'pass' | 'fail' | 'neutral' | string;
    score: number;
    detail: string;
}

export interface ConfluenceSummary {
    available: boolean;
    setup_grade: 'A+' | 'A' | 'B' | 'C' | 'NONE' | string;
    recommended_action: 'BUY' | 'SELL' | 'HOLD' | string;
    direction?: 'LONG' | 'SHORT' | null;
    candidate_direction?: 'LONG' | 'SHORT';
    confluence_score: number;
    edge_margin?: number;
    passed_count: number;
    total_checks: number;
    rr_ratio: number;
    entry_price?: number;
    stop_price?: number;
    target_price?: number;
    pattern_conflict?: boolean;
    ml_conflict?: boolean;
    checks: ConfluenceCheckItem[];
    blockers: string[];
    summary: string;
}

export interface ChartVisionData {
    available: boolean;
    symbol?: string;
    timeframe?: string;
    classifier?: ChartVisionClassifierData | null;
    yolo?: ChartVisionYoloData | null;
    raw_dominant_signal?: 'BUY' | 'HOLD' | 'SELL' | string;
    raw_confidence?: number;
    dominant_signal: 'BUY' | 'HOLD' | 'SELL' | string;
    confidence: number;
    setup_grade?: string;
    confluence?: ConfluenceSummary | null;
    support_prices: number[];
    resistance_prices: number[];
    patterns: string[];
    summary?: string;
}

export interface IndicatorData {
    rsi: number[];
    macd: { line: number[]; signal: number[]; histogram: number[] };
    atr: number[];
    bollinger: { upper: number[]; middle: number[]; lower: number[] };
    ml_prediction?: {
        direction: 'UP' | 'DOWN';
        action?: 'BUY' | 'SELL' | 'HOLD';
        abstained?: boolean;
        confidence: number;
        raw_probabilities?: { SELL: number; HOLD: number; BUY: number };
        magnitude: number;
        entry_price: number;
        stop_price: number;
        target_price: number;
        model_accuracy: number;
        holdout_accuracy?: number;
        setup_precision?: number;
        directional_win_rate?: number;
        meta_win_probability?: number | null;
        signal_coverage?: number;
        top_features: { name: string; importance: number }[];
        lookforward: number;
        trained_on: number;
        engine?: string;
    } | null;
    chart_vision?: ChartVisionData | null;
    confluence?: ConfluenceSummary | null;
    intraday?: IntradayContextData | null;
}

export interface EquityPoint {
    timestamp: number;
    equity: number;
    cash: number;
    drawdown_pct: number;
}

export interface JournalEntry {
    trade_id: string;
    symbol: string;
    direction: string;
    strategy_name: string;
    entry_price: number;
    exit_price: number;
    net_pnl: number;
    pnl_pct: number;
    confidence: number;
    regime: string;
    exit_reason: string;
    closed_at: number;
    ta_conviction?: number;
    ml_agreed?: boolean;
    llm_review?: string;
}

export interface StrategyRegimeStat {
    strategy: string;
    regime: string;
    total_trades: number;
    wins: number;
    losses: number;
    avg_pnl: number;
}

export interface IntelligenceBreakdown {
    scores: Record<string, number>;
    weights: Record<string, number>;
    confidence: number;
    action: string;
    direction: string;
    chart_vision?: ChartVisionData | null;
}

export interface LLMBudgetState {
    daily_limit: number;
    daily_spent: number;
    daily_remaining: number;
}

export interface WatchlistQuote {
    symbol: string;
    exchange: string;
    currency: string;
    price: number;
    change: number;
    change_pct: number;
    sparkline: number[];
}

export interface PipelineBacktestSummary {
    trades: number;
    wins: number;
    win_rate: number;
    avg_r: number;
    profit_factor: number;
    total_return_pct: number;
    sharpe_ratio: number;
    max_drawdown_pct: number;
    walk_forward_consistency?: number | null;
}

export interface PipelineBacktestResult {
    status: string;
    symbol: string;
    timeframe: string;
    market?: string;
    bars_evaluated: number;
    min_grade?: string;
    ml_engine?: string;
    baseline_ml?: PipelineBacktestSummary;
    combined_pipeline?: PipelineBacktestSummary;
    win_rate_lift_pct?: number;
    earnings?: { safe: boolean; earnings_date?: string | null; days_until?: number | null };
    error?: string;
}

export interface CalibrationSummary {
    available: boolean;
    symbol?: string;
    total_recorded: number;
    graded_count: number;
    pending_count: number;
    brier_score: number | null;
    brier_skill_score: number | null;
    empirical_win_rate: number | null;
    active_trade_win_rate?: number | null;
    active_trades_graded?: number;
    calibration_gate_passed: boolean;
    status: 'WARMING_UP' | 'CALIBRATED' | 'DRIFT_ALERT' | 'NO_DATABASE' | 'UNAVAILABLE' | string;
    source_brier: Record<string, number>;
    adaptive_weights: Record<string, number>;
}

export interface WatchlistBenchmarkRow {
    symbol: string;
    bars: number;
    ml_win_rate: number;
    ml_trades: number;
    combined_win_rate: number;
    combined_trades: number;
    avg_r: number;
    profit_factor: number;
    max_drawdown_pct: number;
    total_return_pct: number;
    win_rate_lift_pct: number;
}

export interface WatchlistBenchmarkResult {
    status: string;
    timeframe: string;
    market: string;
    min_grade?: string;
    symbols_tested: number;
    total_trades?: number;
    avg_combined_win_rate?: number;
    avg_baseline_win_rate?: number;
    avg_win_rate_lift_pct?: number;
    results: WatchlistBenchmarkRow[];
    error?: string;
}

export interface SymbolIntelligence {
    symbol: string;
    weights: Record<string, number>;
    scores: Record<string, number>;
    composite_confidence: number;
    trade_count: number;
    ta_available?: boolean;
    calibration?: CalibrationSummary | null;
    ml_prediction?: IndicatorData['ml_prediction'];
    earnings?: { safe: boolean; earnings_date?: string | null; days_until?: number | null } | null;
    chart_vision?: ChartVisionData | null;
    confluence?: ConfluenceSummary | null;
    debate?: {
        symbol: string;
        conviction: number;
        direction: string;
        rating?: string | null;
        debate_summary: string;
        risk_assessment: string;
        analyst_reports?: Record<string, any>;
        cached_at: string | null;
    } | null;
}

// ══════════════════════════════════════════════════════════════
// STORE
// ══════════════════════════════════════════════════════════════

export interface TradingState {
    // Symbol selection
    selectedSymbol: string;
    selectedTimeframe: string;
    symbols: string[];
    market: string;
    bookMode: 'dual' | 'intraday' | 'long_term';
    dualBooks: DualBookSummary | null;

    // Long-Term Screener & Research
    screenerCandidates: LongTermCandidate[];
    longTermTheses: LongTermThesis[];
    screenerLoading: boolean;
    researchingSymbol: string | null;

    // Market data
    candles: CandleData[];
    indicators: IndicatorData | null;

    // Portfolio
    portfolio: PortfolioState | null;

    // Signals and Trades
    activeSignals: Signal[];
    tradeHistory: TradeRecord[];
    recentOrders: OrderRecord[];
    tradeStats: { total: number; wins: number; losses: number; win_rate: number; total_net_pnl: number; avg_r: number };

    // Risk & System
    riskState: RiskState | null;
    systemStatus: SystemStatus | null;

    // Intelligence
    equityCurve: EquityPoint[];
    journal: JournalEntry[];
    strategyStats: StrategyRegimeStat[];
    intelligence: IntelligenceBreakdown | null;
    symbolIntelligence: SymbolIntelligence | null;
    watchlistQuotes: WatchlistQuote[];
    llmBudget: LLMBudgetState | null;
    insights: string[];
    pipelineBacktest: PipelineBacktestResult | null;
    pipelineBacktestLoading: boolean;
    watchlistBenchmark: WatchlistBenchmarkResult | null;
    watchlistBenchmarkLoading: boolean;

    // Model Selection & Persistent Agent Execution
    availableModels: ModelOption[];
    modelsLoading: boolean;
    agentsModel: string;
    chatModel: string;
    runningAgents: Record<string, { startedAt: number; model: string }>;
    agentRunStatus: Record<string, string | null>;
    chatMessages: {
        id: string;
        role: 'user' | 'assistant';
        content: string;
        source?: string;
        timestamp: number;
    }[];
    chatLoading: boolean;

    // Connection
    wsConnected: boolean;
    lastUpdate: number;
    loading: boolean;
    error: string | null;

    // Actions
    fetchAvailableModels: () => Promise<void>;
    setAgentsModel: (modelId: string) => void;
    setChatModel: (modelId: string) => void;
    sendTradingChat: (text: string, apiBase?: string) => Promise<void>;
    stopTradingChat: () => void;
    clearTradingChat: () => void;
    runTradingAgents: (symbol?: string, modelId?: string) => Promise<void>;
    cancelTradingAgents: (symbol?: string) => void;
    setMarket: (market: string) => Promise<void>;
    setBookMode: (mode: 'dual' | 'intraday' | 'long_term') => Promise<void>;
    setSymbol: (symbol: string) => void;
    setTimeframe: (tf: string) => void;
    fetchBooks: () => Promise<void>;
    fetchLongTermScreener: (refresh?: boolean) => Promise<void>;
    runLongTermScan: (topK?: number) => Promise<void>;
    researchLongTermSymbol: (symbol: string) => Promise<LongTermThesis | null>;
    fetchAll: () => Promise<void>;
    fetchCandles: () => Promise<void>;
    fetchIndicators: () => Promise<void>;
    fetchWatchlist: () => Promise<void>;
    fetchSymbolIntelligence: (symbol?: string) => Promise<void>;
    toggleEngineRun: () => Promise<void>;
    closePosition: (symbol: string) => Promise<void>;
    haltRisk: (reason?: string) => Promise<void>;
    resetRisk: () => Promise<void>;
    placeOrder: (symbol: string, side: 'BUY' | 'SELL', quantity: number) => Promise<{ status: string; error?: string; order_id?: string; price?: number }>;
    fetchEquityCurve: () => Promise<void>;
    fetchJournal: () => Promise<void>;
    fetchStrategyStats: () => Promise<void>;
    fetchInsights: () => Promise<void>;
    fetchLLMBudget: () => Promise<void>;
    runPipelineBacktest: (symbol?: string, timeframe?: string, minGrade?: string) => Promise<void>;
    runWatchlistBenchmark: (timeframe?: string, minGrade?: string) => Promise<void>;
    connectWebSocket: () => void;
    disconnectWebSocket: () => void;
}

// Resolved dynamically via getBackendBaseUrl() / getBackendWsBaseUrl()

let wsInstance: WebSocket | null = null;
let candleIntervalId: ReturnType<typeof setInterval> | null = null;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsManuallyDisconnected = false;
let wsBackoffAttempt = 0;
let wsBackendEventsBound = false;
const inflightRequests = new Map<string, Promise<void>>();
const agentAbortControllers = new Map<string, AbortController>();
let chatAbortController: AbortController | null = null;

const WS_BACKOFF_DELAYS_MS = [2500, 5000, 10000, 20000, 30000];

const tradingFetch = (url: string, init: RequestInit = {}, timeoutMs = 4500): Promise<Response> => {
    if (init.signal) {
        return fetch(url, init);
    }
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    return fetch(url, signal ? { ...init, signal } : init);
};

const runSingleFlight = (key: string, fn: () => Promise<void>): Promise<void> => {
    const existing = inflightRequests.get(key);
    if (existing) return existing;
    const p = fn().finally(() => {
        if (inflightRequests.get(key) === p) {
            inflightRequests.delete(key);
        }
    });
    inflightRequests.set(key, p);
    return p;
};

const WELCOME_CHAT_MSG = () => ({
    id: 'welcome',
    role: 'assistant' as const,
    content:
        'Kubera Copilot ready. Ask me about directional bias, Confluence levels, Kubera Council verdict, open positions, calibration, journal audits, or walk-forward backtests.',
    source: 'system',
    timestamp: Date.now(),
});

const readStoredChatMessages = () => {
    try {
        const raw = localStorage.getItem('kubera_chat_messages');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed.slice(-30);
            }
        }
    } catch {
        /* fallback */
    }
    return [WELCOME_CHAT_MSG()];
};

const writeStoredChatMessages = (msgs: any[]) => {
    try {
        localStorage.setItem('kubera_chat_messages', JSON.stringify(msgs.slice(-30)));
    } catch {
        /* ignore quota */
    }
};

const AUTO_MODEL_OPTION: ModelOption = AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
    id: 'auto',
    name: 'Auto (Trading Role)',
    tag: 'local',
    provider: 'auto',
    capacity: 'Uses Trading role',
};

const readStoredPref = (key: string, fallback: string): string => {
    try {
        const val = localStorage.getItem(key);
        return val && val.trim() ? val.trim() : fallback;
    } catch {
        return fallback;
    }
};

const writeStoredPref = (key: string, val: string): void => {
    try {
        localStorage.setItem(key, val);
    } catch {
        /* ignore storage quota/privacy restrictions */
    }
};

let prefsSyncedOnce = false;

export const useTradingStore = create<TradingState>((set, get) => ({
    selectedSymbol: readStoredPref('kubera_symbol', 'AAPL'),
    selectedTimeframe: readStoredPref('kubera_timeframe', '15m'),
    symbols: [],
    market: readStoredPref('kubera_market', 'USA'),
    bookMode: readStoredPref('kubera_book_mode', 'dual') as 'dual' | 'intraday' | 'long_term',
    dualBooks: null,
    screenerCandidates: [],
    longTermTheses: [],
    screenerLoading: false,
    researchingSymbol: null,

    candles: [],
    indicators: null,

    portfolio: null,

    activeSignals: [],
    tradeHistory: [],
    recentOrders: [],
    tradeStats: { total: 0, wins: 0, losses: 0, win_rate: 0, total_net_pnl: 0, avg_r: 0 },

    riskState: null,
    systemStatus: null,

    equityCurve: [],
    journal: [],
    strategyStats: [],
    intelligence: null,
    symbolIntelligence: null,
    watchlistQuotes: [],
    llmBudget: null,
    insights: [],
    pipelineBacktest: null,
    pipelineBacktestLoading: false,
    watchlistBenchmark: null,
    watchlistBenchmarkLoading: false,

    availableModels: [AUTO_MODEL_OPTION],
    modelsLoading: false,
    agentsModel: readStoredPref('kubera_agents_model', 'auto'),
    chatModel: readStoredPref('kubera_chat_model', 'auto'),
    runningAgents: {},
    agentRunStatus: {},
    chatMessages: readStoredChatMessages(),
    chatLoading: false,

    wsConnected: false,
    lastUpdate: 0,
    loading: true,
    error: null,

    setMarket: async (market) => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/market`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ market })
            }, 6000);
            if (res.ok) {
                const data = await res.json();
                const nextMarket = String(data.market || market).toUpperCase();
                const syms: string[] = Array.isArray(data.symbols) ? data.symbols : [];
                const savedSym = readStoredPref('kubera_symbol', '');
                const nextSym = syms.includes(savedSym) ? savedSym : (syms[0] || get().selectedSymbol);
                writeStoredPref('kubera_market', nextMarket);
                writeStoredPref('kubera_symbol', nextSym);
                set({
                    market: nextMarket,
                    symbols: syms,
                    selectedSymbol: nextSym,
                    candles: [],
                    indicators: null,
                    watchlistQuotes: [],
                    symbolIntelligence: null,
                });
                setTimeout(() => {
                    get().fetchAll();
                    get().fetchCandles();
                    get().fetchIndicators();
                    get().fetchWatchlist();
                    get().fetchSymbolIntelligence(nextSym);
                }, 0);
            }
        } catch (err) {
            console.error("Failed to set market:", err);
        }
    },

    setBookMode: async (mode) => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/mode`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ book_mode: mode }),
            }, 6000);
            if (res.ok) {
                const data = await res.json();
                const prevTf = get().selectedTimeframe;
                const nextTf = mode === 'intraday' ? '5m' : mode === 'long_term' ? '1d' : prevTf;
                writeStoredPref('kubera_book_mode', mode);
                writeStoredPref('kubera_timeframe', nextTf);
                set({ bookMode: mode, dualBooks: data, selectedTimeframe: nextTf });
                if (nextTf !== prevTf || mode !== 'dual') {
                    setTimeout(() => {
                        get().fetchCandles();
                        get().fetchIndicators();
                        get().fetchWatchlist();
                    }, 0);
                }
            }
        } catch (err) {
            console.error('Failed to switch book mode:', err);
        }
    },

    setSymbol: (symbol) => {
        writeStoredPref('kubera_symbol', symbol);
        set({ selectedSymbol: symbol, candles: [], indicators: null, symbolIntelligence: null });
        // Re-fetch data for new symbol
        setTimeout(() => {
            get().fetchCandles();
            get().fetchIndicators();
            get().fetchSymbolIntelligence(symbol);
        }, 0);
    },

    setTimeframe: (tf) => {
        writeStoredPref('kubera_timeframe', tf);
        set({ selectedTimeframe: tf, candles: [], indicators: null });
        setTimeout(() => {
            get().fetchCandles();
            get().fetchIndicators();
            get().fetchWatchlist();
        }, 0);
    },

    fetchCandles: async () => {
        const { selectedSymbol, selectedTimeframe } = get();
        return runSingleFlight(`candles:${selectedSymbol}:${selectedTimeframe}`, async () => {
            try {
                const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/candles?symbol=${selectedSymbol}&timeframe=${selectedTimeframe}&limit=200`);
                if (res.ok) {
                    const data = await res.json();
                    const newCandles = data.candles || [];
                    // Only update if data actually changed (prevents unnecessary re-renders)
                    const existing = get().candles;
                    let shouldUpdate = false;
                    
                    if (existing.length === 0 || newCandles.length === 0) {
                        shouldUpdate = true;
                    } else if (existing.length !== newCandles.length) {
                        shouldUpdate = true;
                    } else {
                        const eLast = existing[existing.length - 1];
                        const nLast = newCandles[newCandles.length - 1];
                        if (
                            eLast.time !== nLast.time ||
                            eLast.close !== nLast.close ||
                            eLast.high !== nLast.high ||
                            eLast.low !== nLast.low ||
                            eLast.volume !== nLast.volume
                        ) {
                            shouldUpdate = true;
                        }
                    }

                    if (shouldUpdate && get().selectedSymbol === selectedSymbol && get().selectedTimeframe === selectedTimeframe) {
                        set({ candles: newCandles });
                    }
                }
            } catch (e) {
                console.error('Failed to fetch candles:', e);
            }
        });
    },

    fetchIndicators: async () => {
        const { selectedSymbol, selectedTimeframe } = get();
        return runSingleFlight(`indicators:${selectedSymbol}:${selectedTimeframe}`, async () => {
            try {
                const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/indicators?symbol=${selectedSymbol}&timeframe=${selectedTimeframe}`);
                if (res.ok) {
                    const data = await res.json();
                    if (get().selectedSymbol === selectedSymbol && get().selectedTimeframe === selectedTimeframe) {
                        set({ indicators: data.indicators || null });
                    }
                }
            } catch (e) {
                console.error('Failed to fetch indicators:', e);
            }
        });
    },

    fetchAll: async () => {
        return runSingleFlight('fetchAll', async () => {
            set({ loading: true, error: null });
            try {
                const [portfolioRes, signalsRes, riskRes, symbolsRes, systemRes] = await Promise.allSettled([
                    tradingFetch(`${getBackendBaseUrl()}/api/trading/portfolio`),
                    tradingFetch(`${getBackendBaseUrl()}/api/trading/signals`),
                    tradingFetch(`${getBackendBaseUrl()}/api/trading/risk`),
                    tradingFetch(`${getBackendBaseUrl()}/api/trading/symbols`),
                    tradingFetch(`${getBackendBaseUrl()}/api/trading/system`),
                ]);

                if (portfolioRes.status === 'fulfilled' && portfolioRes.value.ok) {
                    const data = await portfolioRes.value.json();
                    set({ portfolio: data, dualBooks: data.books || get().dualBooks });
                }

                if (signalsRes.status === 'fulfilled' && signalsRes.value.ok) {
                    const data = await signalsRes.value.json();
                    set({
                        activeSignals: data.active || [],
                        tradeHistory: data.history || [],
                        recentOrders: data.recentOrders || [],
                        tradeStats: data.stats || get().tradeStats,
                    });
                }

                if (riskRes.status === 'fulfilled' && riskRes.value.ok) {
                    const data = await riskRes.value.json();
                    set({ riskState: data });
                }

                let serverMarket: string | null = null;
                if (systemRes.status === 'fulfilled' && systemRes.value.ok) {
                    const data = await systemRes.value.json();
                    const mkt = data.market ? String(data.market).toUpperCase() : get().market;
                    serverMarket = mkt;
                    const savedBookMode = readStoredPref('kubera_book_mode', '');
                    const bMode = (savedBookMode && ['dual', 'intraday', 'long_term'].includes(savedBookMode)
                        ? savedBookMode
                        : (data.book_mode ? String(data.book_mode).toLowerCase() : get().bookMode)) as 'dual' | 'intraday' | 'long_term';
                    set({ systemStatus: data, market: mkt, bookMode: bMode });
                }

                // On first mount after reopening, restore the user's saved market if backend booted into a different one
                if (!prefsSyncedOnce && serverMarket) {
                    prefsSyncedOnce = true;
                    let savedMarket = '';
                    try {
                        savedMarket = String(localStorage.getItem('kubera_market') || '').trim().toUpperCase();
                    } catch {
                        savedMarket = '';
                    }
                    if ((savedMarket === 'IND' || savedMarket === 'USA') && savedMarket !== serverMarket) {
                        await get().setMarket(savedMarket);
                        set({ loading: false });
                        return;
                    }
                }

                if (symbolsRes.status === 'fulfilled' && symbolsRes.value.ok) {
                    const data = await symbolsRes.value.json();
                    if (data.symbols?.length > 0) {
                        const savedSym = readStoredPref('kubera_symbol', get().selectedSymbol);
                        const resolvedSym = data.symbols.includes(savedSym) ? savedSym : data.symbols[0];
                        set({ symbols: data.symbols, selectedSymbol: resolvedSym });
                    }
                }

                set({ loading: false, lastUpdate: Date.now() });

                // Fetch chart, watchlist & intelligence sequentially in small batches so Chromium's 6-socket pool never saturates
                await Promise.allSettled([
                    get().fetchCandles(),
                    get().fetchIndicators(),
                ]);
                await Promise.allSettled([
                    get().fetchWatchlist(),
                    get().fetchSymbolIntelligence(get().selectedSymbol),
                ]);

            } catch (e: any) {
                set({ loading: false, error: e.message || 'Failed to connect to backend' });
            }
        });
    },

    fetchWatchlist: async () => {
        const { selectedTimeframe } = get();
        return runSingleFlight(`watchlist:${selectedTimeframe}`, async () => {
            try {
                const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/watchlist?timeframe=${selectedTimeframe}`, {}, 6000);
                if (res.ok) {
                    const data = await res.json();
                    set({ watchlistQuotes: data.quotes || [] });
                }
            } catch (e) {
                console.error('Failed to fetch watchlist quotes:', e);
            }
        });
    },

    fetchSymbolIntelligence: async (symbolArg?: string) => {
        const sym = symbolArg || get().selectedSymbol;
        const tf = get().selectedTimeframe;
        if (!sym) return;
        return runSingleFlight(`intel:${sym}:${tf}`, async () => {
            try {
                const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/intelligence/${encodeURIComponent(sym)}?timeframe=${tf}`, {}, 6000);
                if (res.ok) {
                    const data = await res.json();
                    if (get().selectedSymbol === sym) {
                        set({ symbolIntelligence: data });
                    }
                }
            } catch (e) {
                console.error('Failed to fetch intelligence breakdown:', e);
            }
        });
    },

    toggleEngineRun: async () => {
        const running = Boolean(get().systemStatus?.running);
        const endpoint = running ? '/api/trading/stop' : '/api/trading/start';
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: running ? undefined : JSON.stringify({ mode: 'paper', symbols: get().symbols, initial_capital: 10000 }),
            }, 8000);
            if (res.ok) {
                const data = await res.json();
                const nextRunning = typeof data.running === 'boolean' ? data.running : !running;
                set((state) => ({
                    error: null,
                    systemStatus: state.systemStatus
                        ? { ...state.systemStatus, running: nextRunning }
                        : { running: nextRunning, mode: 'paper', market: state.market, bar_counter: 0, symbols: state.symbols, broker: {} },
                }));
                await get().fetchAll();
                await get().fetchEquityCurve();
            } else {
                const errText = await res.text();
                set({ error: `Engine ${running ? 'stop' : 'start'} failed (${res.status}): ${errText}` });
            }
        } catch (e: any) {
            console.error('Failed to toggle trading engine:', e);
            set({ error: `Engine toggle failed: ${e?.message || 'Backend unreachable'}` });
        }
    },

    closePosition: async (symbol: string) => {
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/positions/${encodeURIComponent(symbol)}/close`, {
                method: 'POST',
            });
            if (res.ok) {
                await Promise.allSettled([get().fetchAll(), get().fetchEquityCurve(), get().fetchJournal()]);
            }
        } catch (e) {
            console.error('Failed to close position:', e);
        }
    },

    haltRisk: async (reason = 'Manual emergency halt') => {
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/risk/halt?reason=${encodeURIComponent(reason)}`, {
                method: 'POST',
            });
            if (res.ok) await get().fetchAll();
        } catch (e) {
            console.error('Failed to halt risk engine:', e);
        }
    },

    resetRisk: async () => {
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/risk/reset`, { method: 'POST' });
            if (res.ok) await get().fetchAll();
        } catch (e) {
            console.error('Failed to reset risk engine:', e);
        }
    },

    placeOrder: async (symbol: string, side: 'BUY' | 'SELL', quantity: number) => {
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/order`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol, side, quantity, order_type: 'MARKET' }),
            });
            const data = await res.json();
            if (!res.ok) {
                return { status: 'ERROR', error: data.detail || 'Order failed' };
            }
            await get().fetchAll();
            return data;
        } catch (e: any) {
            return { status: 'ERROR', error: e.message || 'Network error' };
        }
    },

    fetchEquityCurve: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/equity-curve?limit=500`);
            if (res.ok) {
                const data = await res.json();
                set({ equityCurve: data.data || [] });
            }
        } catch (e) {
            console.error('Failed to fetch equity curve:', e);
        }
    },

    fetchJournal: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/trades?limit=200`);
            if (res.ok) {
                const data = await res.json();
                set({ journal: data.trades || [] });
            }
        } catch (e) {
            console.error('Failed to fetch journal:', e);
        }
    },

    fetchStrategyStats: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/strategy-stats`);
            if (res.ok) {
                const data = await res.json();
                set({ strategyStats: data.stats || [] });
            }
        } catch (e) {
            console.error('Failed to fetch strategy stats:', e);
        }
    },

    fetchInsights: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/insights`);
            if (res.ok) {
                const data = await res.json();
                set({ insights: data.insights || [] });
            }
        } catch (e) {
            console.error('Failed to fetch insights:', e);
        }
    },

    fetchLLMBudget: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/llm-budget`);
            if (res.ok) {
                const data = await res.json();
                set({ llmBudget: data.budget || null });
            }
        } catch (e) {
            console.error('Failed to fetch LLM budget:', e);
        }
    },

    runPipelineBacktest: async (symbol, timeframe, minGrade = 'A') => {
        const state = get();
        const targetSym = symbol || state.selectedSymbol || 'AAPL';
        const targetTf = timeframe || state.selectedTimeframe || '15m';
        set({ pipelineBacktestLoading: true });
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/backtest-pipeline`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol: targetSym, timeframe: targetTf, limit: 1000, min_grade: minGrade }),
            });
            if (res.ok) {
                const data = await res.json();
                set({ pipelineBacktest: data, pipelineBacktestLoading: false });
                return;
            }
        } catch (e) {
            console.error('Failed to run pipeline walk-forward backtest:', e);
        }
        set({ pipelineBacktestLoading: false });
    },

    runWatchlistBenchmark: async (timeframe, minGrade = 'A') => {
        const state = get();
        const targetTf = timeframe || state.selectedTimeframe || '15m';
        set({ watchlistBenchmarkLoading: true });
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/benchmark-watchlist`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    timeframe: targetTf,
                    min_grade: minGrade,
                    limit: 600,
                    ...(state.symbols.length ? { symbols: state.symbols.slice(0, 6) } : {}),
                }),
            });
            if (res.ok) {
                const data = await res.json();
                set({ watchlistBenchmark: data, watchlistBenchmarkLoading: false });
                return;
            }
        } catch (e) {
            console.error('Failed to run watchlist benchmark:', e);
        }
        set({ watchlistBenchmarkLoading: false });
    },

    fetchBooks: async () => {
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/trading/books`);
            if (res.ok) {
                const data = await res.json();
                set({
                    dualBooks: data,
                    bookMode: (data.book_mode || 'dual') as 'dual' | 'intraday' | 'long_term',
                });
            }
        } catch (e) {
            console.error('Failed to fetch Dual-Book summary:', e);
        }
    },

    fetchLongTermScreener: async (refresh = false) => {
        set({ screenerLoading: true });
        try {
            const mkt = get().market || 'USA';
            const res = await tradingFetch(
                `${getBackendBaseUrl()}/api/trading/long-term/screener?market=${encodeURIComponent(mkt)}&limit=12&refresh=${refresh ? 'true' : 'false'}`,
                {},
                12000
            );
            if (res.ok) {
                const data = await res.json();
                set({
                    screenerCandidates: data.candidates || [],
                    longTermTheses: data.theses || [],
                });
            }
        } catch (e) {
            console.error('Failed to fetch long-term screener:', e);
        } finally {
            set({ screenerLoading: false });
        }
    },

    runLongTermScan: async (topK = 5) => {
        set({ screenerLoading: true });
        try {
            const mkt = get().market || 'USA';
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/long-term/scan`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ market: mkt, top_k: topK }),
            });
            if (res.ok) {
                const data = await res.json();
                set({
                    screenerCandidates: data.candidates || [],
                    longTermTheses: data.theses || [],
                });
            }
        } catch (e) {
            console.error('Failed to scan long-term market:', e);
        } finally {
            set({ screenerLoading: false });
        }
    },

    researchLongTermSymbol: async (symbol: string) => {
        const sym = symbol.trim().toUpperCase();
        if (!sym) return null;
        set({ researchingSymbol: sym });
        try {
            const mkt = get().market || 'USA';
            const res = await fetch(
                `${getBackendBaseUrl()}/api/trading/long-term/research/${encodeURIComponent(sym)}?market=${encodeURIComponent(mkt)}`,
                { method: 'POST' }
            );
            if (res.ok) {
                const data = await res.json();
                const thesis = data.thesis as LongTermThesis | undefined;
                if (thesis) {
                    set((state) => ({
                        longTermTheses: [
                            thesis,
                            ...state.longTermTheses.filter((t) => t.symbol.toUpperCase() !== sym),
                        ],
                        screenerCandidates: state.screenerCandidates.map((c) =>
                            c.symbol.toUpperCase() === sym ? { ...c, ...thesis } : c
                        ),
                    }));
                    return thesis;
                }
            }
        } catch (e) {
            console.error('Failed to research long-term symbol:', e);
        } finally {
            set({ researchingSymbol: null });
        }
        return null;
    },

    connectWebSocket: () => {
        wsManuallyDisconnected = false;
        if (!wsBackendEventsBound && typeof window !== 'undefined') {
            wsBackendEventsBound = true;
            const handleBackendOnline = () => {
                if (wsManuallyDisconnected) return;
                wsBackoffAttempt = 0;
                if (wsReconnectTimer) {
                    clearTimeout(wsReconnectTimer);
                    wsReconnectTimer = null;
                }
                if (!wsInstance || wsInstance.readyState === WebSocket.CLOSED || wsInstance.readyState === WebSocket.CLOSING) {
                    get().connectWebSocket();
                } else {
                    void get().fetchAll();
                }
            };
            window.addEventListener(BACKEND_PORT_CHANGED_EVENT, handleBackendOnline);
            window.addEventListener('sutra:backend-connected', handleBackendOnline);
        }

        if (wsInstance && (wsInstance.readyState === WebSocket.OPEN || wsInstance.readyState === WebSocket.CONNECTING)) {
            return;
        }
        if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
        }

        const ws = new WebSocket(`${getBackendWsBaseUrl()}/api/trading/ws`);
        wsInstance = ws;

        ws.onopen = () => {
            wsBackoffAttempt = 0;
            set({ wsConnected: true, error: null });
            void get().fetchAll();

            // ── LIVE CANDLE POLLING: Refresh chart data every 3 seconds when visible ──
            if (candleIntervalId) clearInterval(candleIntervalId);
            candleIntervalId = setInterval(() => {
                if (document.hidden) return;
                void get().fetchCandles();
                void get().fetchIndicators();
            }, 3_000);
        };

        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'HEARTBEAT' && data.data) {
                    set({
                        portfolio: data.data.portfolio,
                        dualBooks: data.data.portfolio?.books || get().dualBooks,
                        activeSignals: data.data.activeSignals || [],
                        tradeHistory: data.data.tradeHistory || [],
                        recentOrders: data.data.recentOrders || [],
                        systemStatus: data.data.system,
                        riskState: data.data.risk,
                        lastUpdate: Date.now(),
                    });

                    // Process trading events and auto-refresh relevant slices
                    const events = data.data.events || [];
                    if (events.length > 0) {
                        let refreshEquity = false;
                        let refreshJournal = false;
                        let refreshStats = false;
                        let refreshInsights = false;
                        let completedTaSymbol: string | null = null;

                        for (const evt of events) {
                            switch (evt.type) {
                                case 'trading:trade_closed':
                                    refreshJournal = true;
                                    refreshStats = true;
                                    refreshEquity = true;
                                    break;
                                case 'trading:portfolio_update':
                                    refreshEquity = true;
                                    break;
                                case 'trading:learning_insight':
                                    refreshInsights = true;
                                    break;
                                case 'trading:ta_analysis_complete': {
                                    const evtSym = String(evt.data?.symbol || '').trim().toUpperCase();
                                    if (evtSym) completedTaSymbol = evtSym;
                                    break;
                                }
                                case 'trading:risk_mode_change':
                                case 'trading:signal_fired':
                                case 'trading:trade_executed':
                                    break;
                            }
                        }

                        if (refreshEquity) get().fetchEquityCurve();
                        if (refreshJournal) get().fetchJournal();
                        if (refreshStats) get().fetchStrategyStats();
                        if (refreshInsights) get().fetchInsights();
                        if (completedTaSymbol) {
                            const doneSym = completedTaSymbol;
                            set((state) => ({
                                agentRunStatus: { ...state.agentRunStatus, [doneSym]: null },
                            }));
                            if (doneSym === get().selectedSymbol.toUpperCase()) {
                                get().fetchSymbolIntelligence(doneSym);
                            }
                        }
                    }
                }
            } catch (e) {
                console.error('Failed to parse WebSocket message', e);
            }
        };

        ws.onclose = () => {
            if (wsInstance === ws) {
                wsInstance = null;
            }
            set({ wsConnected: false });
            if (candleIntervalId) { clearInterval(candleIntervalId); candleIntervalId = null; }
            if (wsManuallyDisconnected) return;
            const delay = WS_BACKOFF_DELAYS_MS[Math.min(wsBackoffAttempt, WS_BACKOFF_DELAYS_MS.length - 1)];
            wsBackoffAttempt += 1;
            if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
            wsReconnectTimer = setTimeout(() => {
                wsReconnectTimer = null;
                if (!wsManuallyDisconnected) {
                    get().connectWebSocket();
                }
            }, delay);
        };

        ws.onerror = () => {
            set({ error: 'WebSocket connection error' });
            try {
                ws.close();
            } catch {
                // ignore already closed socket
            }
        };
    },

    fetchAvailableModels: async () => {
        set({ modelsLoading: true });
        try {
            const res = await tradingFetch(`${getBackendBaseUrl()}/api/coding/models`);
            const pyData = res.ok ? await res.json() : null;
            const byId = new Map<string, ModelOption>();
            byId.set('auto', AUTO_MODEL_OPTION);
            const knownMeta = new Map(AVAILABLE_MODELS.map((m) => [m.id, m]));

            if (pyData && Array.isArray(pyData.models)) {
                for (const m of pyData.models) {
                    if (!m?.id || m.installed === false || m.available === false || m.retired || m.visionOnly) {
                        continue;
                    }
                    const existing = knownMeta.get(m.id);
                    byId.set(m.id, {
                        id: m.id,
                        name: existing?.name || m.name || m.id,
                        tag: m.tag === 'cloud' ? 'cloud' : 'local',
                        provider: m.provider || existing?.provider,
                        vision: typeof m.vision === 'boolean' ? m.vision : existing?.vision,
                        tools: typeof m.tools === 'boolean' ? m.tools : existing?.tools,
                        thinking: typeof m.thinking === 'boolean' ? m.thinking : existing?.thinking,
                        params: m.params || existing?.params,
                        sizeGb: typeof m.sizeGb === 'number' ? m.sizeGb : existing?.sizeGb,
                        installed: true,
                        available: true,
                        heavy: Boolean(m.heavy),
                        visionOnly: Boolean(m.visionOnly),
                        capacity: m.capacity || existing?.capacity,
                    });
                }
            }
            set({ availableModels: Array.from(byId.values()) });
        } catch (e) {
            console.error('Failed to fetch available models:', e);
        } finally {
            set({ modelsLoading: false });
        }
    },

    setAgentsModel: (modelId: string) => {
        const clean = modelId && modelId.trim() ? modelId.trim() : 'auto';
        writeStoredPref('kubera_agents_model', clean);
        set({ agentsModel: clean });
    },

    setChatModel: (modelId: string) => {
        const clean = modelId && modelId.trim() ? modelId.trim() : 'auto';
        writeStoredPref('kubera_chat_model', clean);
        set({ chatModel: clean });
    },

    clearTradingChat: () => {
        if (chatAbortController) {
            chatAbortController.abort();
            chatAbortController = null;
        }
        const initial = [WELCOME_CHAT_MSG()];
        writeStoredChatMessages(initial);
        set({ chatMessages: initial, chatLoading: false });
    },

    stopTradingChat: () => {
        if (chatAbortController) {
            chatAbortController.abort();
            chatAbortController = null;
        }
        set({ chatLoading: false });
    },

    sendTradingChat: async (rawText: string, apiBaseOverride?: string) => {
        const text = rawText.trim();
        if (!text || get().chatLoading) return;

        const baseUrl = apiBaseOverride || getBackendBaseUrl();
        const priorMsgs = get().chatMessages;
        const userMsg = {
            id: `u-${Date.now()}`,
            role: 'user' as const,
            content: text,
            timestamp: Date.now(),
        };
        const updatedWithUser = [...priorMsgs, userMsg].slice(-30);
        writeStoredChatMessages(updatedWithUser);
        set({ chatMessages: updatedWithUser, chatLoading: true });

        const historyPayload = priorMsgs
            .filter((m) => m.id !== 'welcome' && (m.role === 'user' || m.role === 'assistant'))
            .slice(-10)
            .map((m) => ({ role: m.role, content: m.content }));

        const ctrl = new AbortController();
        chatAbortController = ctrl;
        const timeoutId = setTimeout(() => ctrl.abort(), 125000);

        try {
            const { selectedSymbol, selectedTimeframe, chatModel, availableModels } = get();
            const matchedModel = availableModels.find((m) => m.id === chatModel);
            const res = await fetch(`${baseUrl}/api/trading/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: text,
                    message: text,
                    symbol: selectedSymbol,
                    timeframe: selectedTimeframe,
                    model: chatModel !== 'auto' ? chatModel : undefined,
                    provider: chatModel !== 'auto' ? matchedModel?.provider : undefined,
                    history: historyPayload,
                }),
                signal: ctrl.signal,
            });

            let replyMsg;
            if (res.ok) {
                const data = await res.json();
                replyMsg = {
                    id: `a-${Date.now()}`,
                    role: 'assistant' as const,
                    content: data.reply || data.response || 'No response data from copilot.',
                    source: data.source,
                    timestamp: Date.now(),
                };
            } else {
                replyMsg = {
                    id: `err-${Date.now()}`,
                    role: 'assistant' as const,
                    content: `Copilot query error (${res.status}): ${res.statusText || 'Request failed'}`,
                    source: 'error',
                    timestamp: Date.now(),
                };
            }
            const nextMsgs = [...get().chatMessages, replyMsg].slice(-30);
            writeStoredChatMessages(nextMsgs);
            set({ chatMessages: nextMsgs });
        } catch (err: any) {
            const abortedByUser = chatAbortController === null;
            if (!abortedByUser) {
                const replyMsg = {
                    id: `err-${Date.now()}`,
                    role: 'assistant' as const,
                    content:
                        err?.name === 'AbortError'
                            ? 'Copilot request timed out (125s). Try a faster model like **Gemini 2.5 Flash** or **Groq Llama 3.3 70B**.'
                            : `Connection error: ${err?.message || 'Engine unreachable'}`,
                    source: 'error',
                    timestamp: Date.now(),
                };
                const nextMsgs = [...get().chatMessages, replyMsg].slice(-30);
                writeStoredChatMessages(nextMsgs);
                set({ chatMessages: nextMsgs });
            }
        } finally {
            clearTimeout(timeoutId);
            if (chatAbortController === ctrl) {
                chatAbortController = null;
            }
            set({ chatLoading: false });
        }
    },

    cancelTradingAgents: (symbolArg?: string) => {
        const sym = (symbolArg || get().selectedSymbol || '').trim().toUpperCase();
        if (!sym) return;
        const ctrl = agentAbortControllers.get(sym);
        if (ctrl) {
            ctrl.abort();
            agentAbortControllers.delete(sym);
        }
        set((state) => {
            const nextRunning = { ...state.runningAgents };
            delete nextRunning[sym];
            return {
                runningAgents: nextRunning,
                agentRunStatus: {
                    ...state.agentRunStatus,
                    [sym]: 'Kubera Council run cancelled — showing latest cached reports.',
                },
            };
        });
    },

    runTradingAgents: async (symbolArg?: string, modelIdArg?: string) => {
        const sym = (symbolArg || get().selectedSymbol || '').trim().toUpperCase();
        if (!sym) return;

        // If already running for this symbol, avoid launching duplicate graph run
        if (get().runningAgents[sym]) return;

        const chosenModelId = (modelIdArg ?? get().agentsModel ?? 'auto').trim() || 'auto';
        const matchedOption = get().availableModels.find((m) => m.id === chosenModelId);
        const providerOverride =
            chosenModelId !== 'auto' ? (matchedOption?.provider || undefined) : undefined;

        const ctrl = new AbortController();
        agentAbortControllers.set(sym, ctrl);
        const timeoutId = setTimeout(() => ctrl.abort(), 195000);

        set((state) => ({
            runningAgents: {
                ...state.runningAgents,
                [sym]: { startedAt: Date.now(), model: chosenModelId },
            },
            agentRunStatus: {
                ...state.agentRunStatus,
                [sym]: null,
            },
        }));

        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/analyze/${encodeURIComponent(sym)}?force=true`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    force: true,
                    model: chosenModelId !== 'auto' ? chosenModelId : undefined,
                    provider: providerOverride,
                }),
                signal: ctrl.signal,
            });

            let returnedAnalysis: any = null;
            let nextStatus: string | null = null;
            if (!res.ok) {
                nextStatus = `Kubera Council returned status ${res.status}`;
            } else {
                try {
                    const payload = await res.json();
                    returnedAnalysis = payload?.analysis || null;
                } catch {
                    returnedAnalysis = null;
                }
            }

            if (get().selectedSymbol.toUpperCase() === sym) {
                await get().fetchSymbolIntelligence(sym);
                if (returnedAnalysis?.analyst_reports?._is_fallback) {
                    const existingReports = (get().symbolIntelligence?.debate?.analyst_reports || {}) as Record<string, any>;
                    const hasExistingAnalysts = ['technical', 'news', 'sentiment', 'fundamentals'].some(
                        (k) => typeof existingReports[k] === 'string' && existingReports[k].trim().length > 0
                    );
                    if (hasExistingAnalysts) {
                        nextStatus =
                            'Latest run did not finish in 180s — keeping your completed 5-tab report. Pick a Cloud model (Groq or Gemini) for ~20–45s runs.';
                    } else {
                        nextStatus =
                            'LLM exceeded 180s limit (showing Quant & Vision synthesis). Pick Groq or Gemini from the Model dropdown above.';
                        set((state) =>
                            state.symbolIntelligence && state.symbolIntelligence.symbol.toUpperCase() === sym
                                ? {
                                      symbolIntelligence: {
                                          ...state.symbolIntelligence,
                                          debate: returnedAnalysis,
                                      },
                                  }
                                : state
                        );
                    }
                }
            }

            if (nextStatus) {
                set((state) => ({
                    agentRunStatus: { ...state.agentRunStatus, [sym]: nextStatus },
                }));
            }
        } catch (e: any) {
            const wasCancelledByUser = !agentAbortControllers.has(sym);
            if (!wasCancelledByUser) {
                const msg =
                    e?.name === 'AbortError'
                        ? 'Kubera Council timed out (195s) — fallback quant synthesis active. Try selecting Groq or Gemini.'
                        : 'Kubera Council request failed — check LLM & API Settings.';
                set((state) => ({
                    agentRunStatus: { ...state.agentRunStatus, [sym]: msg },
                }));
            }
        } finally {
            clearTimeout(timeoutId);
            agentAbortControllers.delete(sym);
            set((state) => {
                const nextRunning = { ...state.runningAgents };
                delete nextRunning[sym];
                return { runningAgents: nextRunning };
            });
        }
    },

    disconnectWebSocket: () => {
        wsManuallyDisconnected = true;
        if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
        }
        if (candleIntervalId) { clearInterval(candleIntervalId); candleIntervalId = null; }
        if (wsInstance) {
            wsInstance.onclose = null; // Prevent auto-reconnect
            wsInstance.onerror = null;
            try {
                wsInstance.close();
            } catch {
                // ignore
            }
            wsInstance = null;
            set({ wsConnected: false });
        }
    },
}));
