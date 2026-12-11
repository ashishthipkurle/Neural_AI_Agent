import { create } from 'zustand';
import { getBackendBaseUrl, getBackendWsBaseUrl } from '../lib/backendUrl';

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
}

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
    bar_counter: number;
    symbols: string[];
    broker: Record<string, any>;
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
        confidence: number;
        magnitude: number;
        entry_price: number;
        stop_price: number;
        target_price: number;
        model_accuracy: number;
        top_features: { name: string; importance: number }[];
        lookforward: number;
        trained_on: number;
    } | null;
    chart_vision?: ChartVisionData | null;
    confluence?: ConfluenceSummary | null;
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

export interface SymbolIntelligence {
    symbol: string;
    weights: Record<string, number>;
    scores: Record<string, number>;
    composite_confidence: number;
    trade_count: number;
    chart_vision?: ChartVisionData | null;
    confluence?: ConfluenceSummary | null;
    debate?: {
        symbol: string;
        conviction: number;
        direction: string;
        debate_summary: string;
        risk_assessment: string;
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

    // Connection
    wsConnected: boolean;
    lastUpdate: number;
    loading: boolean;
    error: string | null;

    // Actions
    setMarket: (market: string) => Promise<void>;
    setSymbol: (symbol: string) => void;
    setTimeframe: (tf: string) => void;
    fetchAll: () => Promise<void>;
    fetchCandles: () => Promise<void>;
    fetchIndicators: () => Promise<void>;
    fetchWatchlist: () => Promise<void>;
    fetchSymbolIntelligence: (symbol?: string) => Promise<void>;
    toggleEngineRun: () => Promise<void>;
    placeOrder: (symbol: string, side: 'BUY' | 'SELL', quantity: number) => Promise<{ status: string; error?: string; order_id?: string; price?: number }>;
    fetchEquityCurve: () => Promise<void>;
    fetchJournal: () => Promise<void>;
    fetchStrategyStats: () => Promise<void>;
    fetchInsights: () => Promise<void>;
    fetchLLMBudget: () => Promise<void>;
    connectWebSocket: () => void;
    disconnectWebSocket: () => void;
}

// Resolved dynamically via getBackendBaseUrl() / getBackendWsBaseUrl()

let wsInstance: WebSocket | null = null;
let candleIntervalId: ReturnType<typeof setInterval> | null = null;

export const useTradingStore = create<TradingState>((set, get) => ({
    selectedSymbol: 'AAPL',
    selectedTimeframe: '15m',
    symbols: [],
    market: 'USA',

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

    wsConnected: false,
    lastUpdate: 0,
    loading: true,
    error: null,

    setMarket: async (market) => {
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/market`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ market })
            });
            if (res.ok) {
                const data = await res.json();
                set({ market: data.market, symbols: data.symbols, selectedSymbol: data.symbols[0], candles: [], indicators: null, watchlistQuotes: [] });
                setTimeout(() => {
                    get().fetchAll();
                    get().fetchCandles();
                    get().fetchIndicators();
                    get().fetchWatchlist();
                    get().fetchSymbolIntelligence(data.symbols[0]);
                }, 0);
            }
        } catch (err) {
            console.error("Failed to set market:", err);
        }
    },

    setSymbol: (symbol) => {
        set({ selectedSymbol: symbol, candles: [], indicators: null, symbolIntelligence: null });
        // Re-fetch data for new symbol
        setTimeout(() => {
            get().fetchCandles();
            get().fetchIndicators();
            get().fetchSymbolIntelligence(symbol);
        }, 0);
    },

    setTimeframe: (tf) => {
        set({ selectedTimeframe: tf, candles: [], indicators: null });
        setTimeout(() => {
            get().fetchCandles();
            get().fetchIndicators();
            get().fetchWatchlist();
        }, 0);
    },

    fetchCandles: async () => {
        const { selectedSymbol, selectedTimeframe } = get();
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/candles?symbol=${selectedSymbol}&timeframe=${selectedTimeframe}&limit=200`);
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

                if (shouldUpdate) {
                    set({ candles: newCandles });
                }
            }
        } catch (e) {
            console.error('Failed to fetch candles:', e);
        }
    },

    fetchIndicators: async () => {
        const { selectedSymbol, selectedTimeframe } = get();
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/indicators?symbol=${selectedSymbol}&timeframe=${selectedTimeframe}`);
            if (res.ok) {
                const data = await res.json();
                set({ indicators: data.indicators || null });
            }
        } catch (e) {
            console.error('Failed to fetch indicators:', e);
        }
    },

    fetchAll: async () => {
        set({ loading: true, error: null });
        try {
            const [portfolioRes, signalsRes, riskRes, symbolsRes, systemRes] = await Promise.allSettled([
                fetch(`${getBackendBaseUrl()}/api/trading/portfolio`),
                fetch(`${getBackendBaseUrl()}/api/trading/signals`),
                fetch(`${getBackendBaseUrl()}/api/trading/risk`),
                fetch(`${getBackendBaseUrl()}/api/trading/symbols`),
                fetch(`${getBackendBaseUrl()}/api/trading/system`),
            ]);

            if (portfolioRes.status === 'fulfilled' && portfolioRes.value.ok) {
                const data = await portfolioRes.value.json();
                set({ portfolio: data });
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

            if (symbolsRes.status === 'fulfilled' && symbolsRes.value.ok) {
                const data = await symbolsRes.value.json();
                if (data.symbols?.length > 0) {
                    set({ symbols: data.symbols });
                    // Set default symbol if current one isn't in the list
                    if (!data.symbols.includes(get().selectedSymbol)) {
                        set({ selectedSymbol: data.symbols[0] });
                    }
                }
            }

            if (systemRes.status === 'fulfilled' && systemRes.value.ok) {
                const data = await systemRes.value.json();
                set({ systemStatus: data });
            }

            set({ loading: false, lastUpdate: Date.now() });

            // Also fetch chart, watchlist & intelligence data
            await Promise.allSettled([
                get().fetchCandles(),
                get().fetchIndicators(),
                get().fetchWatchlist(),
                get().fetchSymbolIntelligence(get().selectedSymbol),
            ]);

        } catch (e: any) {
            set({ loading: false, error: e.message || 'Failed to connect to backend' });
        }
    },

    fetchWatchlist: async () => {
        const { selectedTimeframe } = get();
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/watchlist?timeframe=${selectedTimeframe}`);
            if (res.ok) {
                const data = await res.json();
                set({ watchlistQuotes: data.quotes || [] });
            }
        } catch (e) {
            console.error('Failed to fetch watchlist quotes:', e);
        }
    },

    fetchSymbolIntelligence: async (symbolArg?: string) => {
        const sym = symbolArg || get().selectedSymbol;
        const tf = get().selectedTimeframe;
        if (!sym) return;
        try {
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/intelligence/${encodeURIComponent(sym)}?timeframe=${tf}`);
            if (res.ok) {
                const data = await res.json();
                set({ symbolIntelligence: data });
            }
        } catch (e) {
            console.error('Failed to fetch intelligence breakdown:', e);
        }
    },

    toggleEngineRun: async () => {
        const running = Boolean(get().systemStatus?.running);
        const endpoint = running ? '/api/trading/stop' : '/api/trading/start';
        try {
            const res = await fetch(`${getBackendBaseUrl()}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: running ? undefined : JSON.stringify({ mode: 'paper', symbols: get().symbols, initial_capital: 10000 }),
            });
            if (res.ok) {
                await get().fetchAll();
            }
        } catch (e) {
            console.error('Failed to toggle trading engine:', e);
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
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/equity-curve?limit=500`);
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
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/trades?limit=200`);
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
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/strategy-stats`);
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
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/insights`);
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
            const res = await fetch(`${getBackendBaseUrl()}/api/trading/llm-budget`);
            if (res.ok) {
                const data = await res.json();
                set({ llmBudget: data.budget || null });
            }
        } catch (e) {
            console.error('Failed to fetch LLM budget:', e);
        }
    },

    connectWebSocket: () => {
        if (wsInstance) return;

        const ws = new WebSocket(`${getBackendWsBaseUrl()}/api/trading/ws`);
        wsInstance = ws;

        ws.onopen = () => {
            set({ wsConnected: true, error: null });
            // Initial data fetch
            get().fetchAll();

            // ── LIVE CANDLE POLLING: Refresh chart data every 3 seconds ──
            if (candleIntervalId) clearInterval(candleIntervalId);
            candleIntervalId = setInterval(() => {
                get().fetchCandles();
                get().fetchIndicators();
            }, 3_000); // 3 seconds for near-real-time updates
        };

        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'HEARTBEAT' && data.data) {
                    set({
                        portfolio: data.data.portfolio,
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
                                case 'trading:risk_mode_change':
                                case 'trading:signal_fired':
                                case 'trading:trade_executed':
                                case 'trading:ta_analysis_complete':
                                    break;
                            }
                        }

                        if (refreshEquity) get().fetchEquityCurve();
                        if (refreshJournal) get().fetchJournal();
                        if (refreshStats) get().fetchStrategyStats();
                        if (refreshInsights) get().fetchInsights();
                    }
                }
            } catch (e) {
                console.error('Failed to parse WebSocket message', e);
            }
        };

        ws.onclose = () => {
            wsInstance = null;
            set({ wsConnected: false });
            // Stop candle polling
            if (candleIntervalId) { clearInterval(candleIntervalId); candleIntervalId = null; }
            // Reconnect attempt
            setTimeout(() => {
                get().connectWebSocket();
            }, 5000);
        };

        ws.onerror = () => {
            set({ error: 'WebSocket connection error' });
            ws.close();
        };
    },

    disconnectWebSocket: () => {
        // Stop candle polling
        if (candleIntervalId) { clearInterval(candleIntervalId); candleIntervalId = null; }
        if (wsInstance) {
            wsInstance.onclose = null; // Prevent auto-reconnect
            wsInstance.close();
            wsInstance = null;
            set({ wsConnected: false });
        }
    },
}));
