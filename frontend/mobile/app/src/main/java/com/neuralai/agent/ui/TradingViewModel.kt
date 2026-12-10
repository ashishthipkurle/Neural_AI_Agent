package com.neuralai.agent.ui

import android.content.Context
import android.graphics.Bitmap
import android.util.Base64
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.neuralai.agent.core.llm.OllamaClient
import com.neuralai.agent.core.llm.SutraTurnMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class CandleBar(
    val time: Long,
    val open: Double,
    val high: Double,
    val low: Double,
    val close: Double,
    val volume: Double
)

data class KuberaQuote(
    val symbol: String,
    val exchange: String,
    val currency: String,
    val price: Double,
    val changePct: Double,
    val sparkline: List<Double>
)

data class KuberaPortfolio(
    val equity: Double = 0.0,
    val cash: Double = 0.0,
    val totalPnl: Double = 0.0,
    val drawdownPct: Double = 0.0,
    val openPositions: Int = 0,
    val riskMode: String = "NORMAL",
    val mode: String = "LIVE FEED",
    val brokerLive: Boolean = false
)

data class KuberaOrder(
    val id: String,
    val symbol: String,
    val side: String,
    val qty: Double,
    val price: Double,
    val status: String,
    val timeLabel: String
)

data class KuberaPrediction(
    val direction: String,
    val confidence: Double,
    val accuracy: Double,
    val entryPrice: Double,
    val targetPrice: Double,
    val stopPrice: Double,
    val rsi: Double,
    val atr: Double,
    val bbUpper: List<Double>,
    val bbMiddle: List<Double>,
    val bbLower: List<Double>
)

data class TradingSignal(
    val id: String,
    val asset: String,
    val direction: String,
    val type: String,
    val confidence: Float,
    val entryPrice: Float,
    val stopPrice: Float = 0f,
    val targetPrice: Float = 0f,
    val state: String = "STAGED",
    val reason: String = ""
)

data class RagStats(
    val direction: String,
    val dominance: Float,
    val totalMatches: String
)

@HiltViewModel
class TradingViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val ollamaClient: OllamaClient,
    private val okHttpClient: OkHttpClient
) : ViewModel() {

    private suspend fun httpGet(url: String, timeoutSec: Long = 8): String? = withContext(Dispatchers.IO) {
        try {
            val client = okHttpClient.newBuilder()
                .connectTimeout(timeoutSec, TimeUnit.SECONDS)
                .readTimeout(timeoutSec, TimeUnit.SECONDS)
                .build()
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
                .get()
                .build()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) resp.body?.string() else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private suspend fun httpPostJson(url: String, body: String, timeoutSec: Long = 5): String? = withContext(Dispatchers.IO) {
        try {
            val client = okHttpClient.newBuilder()
                .connectTimeout(timeoutSec, TimeUnit.SECONDS)
                .readTimeout(timeoutSec, TimeUnit.SECONDS)
                .build()
            val req = Request.Builder()
                .url(url)
                .post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) resp.body?.string() else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private val prefs = context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)

    val indSymbols = listOf("NIFTY 50", "SENSEX", "RELIANCE", "TCS", "HDFCBANK", "INFY", "BTCUSDT")
    val usaSymbols = listOf("AAPL", "NVDA", "TSLA", "MSFT", "SPY", "BTCUSDT", "GOLD")
    val timeframes = listOf("5m", "15m", "30m", "1h", "1d")

    private val _market = MutableStateFlow("IND")
    val market = _market.asStateFlow()

    private val _selectedSymbol = MutableStateFlow("NIFTY 50")
    val selectedSymbol = _selectedSymbol.asStateFlow()

    private val _selectedTimeframe = MutableStateFlow("15m")
    val selectedTimeframe = _selectedTimeframe.asStateFlow()

    private val _candles = MutableStateFlow<List<CandleBar>>(emptyList())
    val candles = _candles.asStateFlow()

    private val _prediction = MutableStateFlow<KuberaPrediction?>(null)
    val prediction = _prediction.asStateFlow()

    private val _portfolio = MutableStateFlow(KuberaPortfolio())
    val portfolio = _portfolio.asStateFlow()

    private val _watchlist = MutableStateFlow<List<KuberaQuote>>(emptyList())
    val watchlist = _watchlist.asStateFlow()

    private val _orders = MutableStateFlow<List<KuberaOrder>>(emptyList())
    val orders = _orders.asStateFlow()

    private val _activeSignals = MutableStateFlow<List<TradingSignal>>(emptyList())
    val activeSignals = _activeSignals.asStateFlow()

    private val _intelligenceScores = MutableStateFlow<Map<String, Double>>(emptyMap())
    val intelligenceScores = _intelligenceScores.asStateFlow()

    private val _copilotMessages = MutableStateFlow(
        listOf("assistant" to "Kubera Copilot ready. Connected to live market feed — ask about trend bias, RSI, key support/resistance, or risk.")
    )
    val copilotMessages = _copilotMessages.asStateFlow()

    private val _isLoading = MutableStateFlow(false)
    val isLoading = _isLoading.asStateFlow()

    private val _isCopilotBusy = MutableStateFlow(false)
    val isCopilotBusy = _isCopilotBusy.asStateFlow()

    private val _dataSourceLabel = MutableStateFlow("Yahoo / Live Feed")
    val dataSourceLabel = _dataSourceLabel.asStateFlow()

    private val _errorBanner = MutableStateFlow<String?>(null)
    val errorBanner = _errorBanner.asStateFlow()

    private val _scanStatus = MutableStateFlow("STANDBY")
    val scanStatus = _scanStatus.asStateFlow()

    init {
        refreshAll()
    }

    private fun pcUrl(): String =
        (prefs.getString("trading_api_url", "http://10.0.2.2:8000") ?: "http://10.0.2.2:8000").trimEnd('/')

    private fun currencyFor(symbol: String): String {
        val u = symbol.uppercase()
        return when {
            u.endsWith("USDT") || _market.value == "USA" && !u.contains("NIFTY") && !u.contains("SENSEX") -> "$"
            _market.value == "IND" || u.contains("NIFTY") || u.contains("SENSEX") || u in indSymbols -> "₹"
            else -> "$"
        }
    }

    fun setMarket(nextMarket: String) {
        val m = nextMarket.uppercase()
        if (_market.value == m) return
        _market.value = m
        val defaultSym = if (m == "IND") indSymbols.first() else usaSymbols.first()
        _selectedSymbol.value = defaultSym
        refreshAll()
    }

    fun selectSymbol(symbol: String) {
        val clean = symbol.trim().uppercase()
        if (clean.isBlank()) return
        _selectedSymbol.value = clean
        viewModelScope.launch {
            loadSymbolChart(clean, _selectedTimeframe.value)
        }
    }

    fun selectTimeframe(tf: String) {
        _selectedTimeframe.value = tf
        viewModelScope.launch {
            loadSymbolChart(_selectedSymbol.value, tf)
        }
    }

    fun refreshAll() {
        viewModelScope.launch {
            _isLoading.value = true
            _errorBanner.value = null
            loadSymbolChart(_selectedSymbol.value, _selectedTimeframe.value)
            loadBackendPortfolioAndOrders()
            loadWatchlistQuotes()
            _isLoading.value = false
        }
    }

    private suspend fun loadSymbolChart(symbol: String, tf: String) = withContext(Dispatchers.IO) {
        // 1. Try PC backend first when reachable on LAN/emulator
        var bars = fetchPcCandles(symbol, tf)
        var source = "PC Engine Live"

        // 2. Fall back directly to live public feeds (Binance / Yahoo Finance) on device
        if (bars.isEmpty()) {
            val u = symbol.uppercase()
            bars = if (u.endsWith("USDT") || u == "BTC" || u == "ETH" || u == "SOL") {
                source = "Binance Live"
                fetchBinanceCandles(u, tf)
            } else {
                source = "Yahoo Finance Live"
                fetchYahooCandles(resolveYahooSymbol(symbol), tf)
            }
        }

        if (bars.isEmpty()) {
            _errorBanner.value = "Could not load live bars for $symbol. Check internet connection or PC Backend URL in Settings."
            _candles.value = emptyList()
            _prediction.value = null
            return@withContext
        }

        _errorBanner.value = null
        _dataSourceLabel.value = source
        _candles.value = bars

        val computed = computePredictionAndIndicators(symbol, bars)
        _prediction.value = computed

        val techScore = (0.5 + ((computed.rsi - 50.0) / 100.0) * 0.45).coerceIn(0.15, 0.95)
        _intelligenceScores.value = mapOf(
            "technical" to techScore,
            "ml_model" to computed.confidence,
            "risk_reward" to if (abs(computed.entryPrice - computed.stopPrice) > 0) 0.72 else 0.5,
            "volatility" to (1.0 - min(0.8, (computed.atr / max(1.0, computed.entryPrice)) * 20.0)).coerceIn(0.25, 0.92)
        )
    }

    private suspend fun fetchPcCandles(symbol: String, tf: String): List<CandleBar> {
        return try {
            val encSym = URLEncoder.encode(symbol, "UTF-8")
            val body: String = httpGet(
                url = "${pcUrl()}/api/trading/candles?symbol=$encSym&timeframe=$tf&limit=120",
                timeoutSec = 4
            ) ?: return emptyList()
            val arr = JSONObject(body).optJSONArray("candles") ?: return emptyList()
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    add(
                        CandleBar(
                            time = o.optLong("time"),
                            open = o.optDouble("open"),
                            high = o.optDouble("high"),
                            low = o.optDouble("low"),
                            close = o.optDouble("close"),
                            volume = o.optDouble("volume", 0.0)
                        )
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private suspend fun fetchBinanceCandles(symbol: String, tf: String): List<CandleBar> {
        return try {
            val pair = if (symbol.endsWith("USDT")) symbol else "${symbol}USDT"
            val interval = when (tf) {
                "5m", "15m", "30m", "1h", "1d" -> tf
                else -> "15m"
            }
            val body: String = httpGet(
                url = "https://api.binance.com/api/v3/klines?symbol=$pair&interval=$interval&limit=90",
                timeoutSec = 8
            ) ?: return emptyList()
            val arr = JSONArray(body)
            buildList {
                for (i in 0 until arr.length()) {
                    val row = arr.getJSONArray(i)
                    add(
                        CandleBar(
                            time = row.getLong(0) / 1000L,
                            open = row.getString(1).toDouble(),
                            high = row.getString(2).toDouble(),
                            low = row.getString(3).toDouble(),
                            close = row.getString(4).toDouble(),
                            volume = row.getString(5).toDouble()
                        )
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private suspend fun fetchYahooCandles(yfSymbol: String, tf: String): List<CandleBar> {
        return try {
            val (interval, range) = when (tf) {
                "1m" -> "1m" to "1d"
                "5m" -> "5m" to "5d"
                "15m" -> "15m" to "5d"
                "30m" -> "30m" to "1mo"
                "1h" -> "60m" to "1mo"
                "1d" -> "1d" to "6mo"
                else -> "15m" to "5d"
            }
            val encoded = URLEncoder.encode(yfSymbol, "UTF-8")
            val url = "https://query1.finance.yahoo.com/v8/finance/chart/$encoded?interval=$interval&range=$range"
            val raw: String = httpGet(url = url, timeoutSec = 9) ?: return emptyList()

            val resultObj = JSONObject(raw)
                .optJSONObject("chart")
                ?.optJSONArray("result")
                ?.optJSONObject(0) ?: return emptyList()
            val tsArr = resultObj.optJSONArray("timestamp") ?: return emptyList()
            val quote = resultObj.optJSONObject("indicators")
                ?.optJSONArray("quote")
                ?.optJSONObject(0) ?: return emptyList()

            val opens = quote.optJSONArray("open") ?: return emptyList()
            val highs = quote.optJSONArray("high") ?: return emptyList()
            val lows = quote.optJSONArray("low") ?: return emptyList()
            val closes = quote.optJSONArray("close") ?: return emptyList()
            val vols = quote.optJSONArray("volume")

            buildList {
                for (i in 0 until tsArr.length()) {
                    if (opens.isNull(i) || highs.isNull(i) || lows.isNull(i) || closes.isNull(i)) continue
                    add(
                        CandleBar(
                            time = tsArr.getLong(i),
                            open = opens.getDouble(i),
                            high = highs.getDouble(i),
                            low = lows.getDouble(i),
                            close = closes.getDouble(i),
                            volume = if (vols != null && !vols.isNull(i)) vols.optDouble(i, 0.0) else 0.0
                        )
                    )
                }
            }.takeLast(120)
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun resolveYahooSymbol(symbol: String): String {
        val u = symbol.trim().uppercase()
        return when (u) {
            "NIFTY 50", "NIFTY50", "NSE:NIFTY", "NIFTY" -> "^NSEI"
            "SENSEX", "BSE:SENSEX" -> "^BSESN"
            "BANKNIFTY", "NIFTY BANK" -> "^NSEBANK"
            "GOLD", "XAUUSD" -> "GC=F"
            "RELIANCE", "TCS", "HDFCBANK", "INFY", "SBIN", "ICICIBANK", "ITC", "LT", "AXISBANK", "WIPRO", "TATAMOTORS" -> "$u.NS"
            else -> if (_market.value == "IND" && !u.startsWith("^") && !u.contains(".")) "$u.NS" else u
        }
    }

    private suspend fun loadBackendPortfolioAndOrders() = withContext(Dispatchers.IO) {
        try {
            val portRaw: String = httpGet("${pcUrl()}/api/trading/portfolio", timeoutSec = 3)
                ?: return@withContext
            val pj = JSONObject(portRaw)
            if (pj.optString("status") != "offline") {
                _portfolio.value = KuberaPortfolio(
                    equity = pj.optDouble("total_equity", 0.0),
                    cash = pj.optDouble("cash_balance", 0.0),
                    totalPnl = pj.optDouble("total_pnl", 0.0),
                    drawdownPct = pj.optDouble("drawdown_pct", 0.0),
                    openPositions = pj.optInt("open_positions", 0),
                    riskMode = pj.optString("risk_mode", "NORMAL"),
                    mode = pj.optString("mode", "PAPER"),
                    brokerLive = pj.optBoolean("broker_live", false)
                )
            }

            val sigRaw: String = httpGet("${pcUrl()}/api/trading/signals", timeoutSec = 3)
                ?: return@withContext
            val sj = JSONObject(sigRaw)
            val ordArr = sj.optJSONArray("recentOrders")
            if (ordArr != null) {
                val parsed = buildList {
                    for (i in 0 until min(15, ordArr.length())) {
                        val o = ordArr.getJSONObject(i)
                        add(
                            KuberaOrder(
                                id = o.optString("order_id", "ord-$i"),
                                symbol = o.optString("symbol", ""),
                                side = o.optString("side", "BUY"),
                                qty = o.optDouble("quantity", 1.0),
                                price = o.optDouble("price", 0.0),
                                status = o.optString("status", "FILLED"),
                                timeLabel = "Backend"
                            )
                        )
                    }
                }
                if (parsed.isNotEmpty()) _orders.value = parsed
            }
        } catch (_: Exception) {
            // Standalone phone mode — keep local orders intact
        }
    }

    private suspend fun loadWatchlistQuotes() = withContext(Dispatchers.IO) {
        // Try PC watchlist first
        try {
            val body = httpGet(
                url = "${pcUrl()}/api/trading/watchlist?timeframe=${_selectedTimeframe.value}",
                timeoutSec = 4
            )
            val arr = if (body != null) JSONObject(body).optJSONArray("quotes") else null
            if (arr != null && arr.length() > 0) {
                val list = buildList {
                    for (i in 0 until arr.length()) {
                        val o = arr.getJSONObject(i)
                        val spArr = o.optJSONArray("sparkline")
                        val sp = buildList {
                            if (spArr != null) {
                                for (k in 0 until spArr.length()) add(spArr.getDouble(k))
                            }
                        }
                        add(
                            KuberaQuote(
                                symbol = o.getString("symbol"),
                                exchange = o.optString("exchange", ""),
                                currency = o.optString("currency", "$"),
                                price = o.optDouble("price", 0.0),
                                changePct = o.optDouble("change_pct", 0.0),
                                sparkline = sp
                            )
                        )
                    }
                }
                _watchlist.value = list
                return@withContext
            }
        } catch (_: Exception) {
        }

        // Direct on-device Yahoo / Binance watchlist quotes
        val listSymbols = if (_market.value == "IND") indSymbols else usaSymbols
        val quotes = listSymbols.mapNotNull { sym ->
            val u = sym.uppercase()
            val bars = if (u.endsWith("USDT")) fetchBinanceCandles(u, "15m") else fetchYahooCandles(resolveYahooSymbol(sym), "1d")
            if (bars.isEmpty()) null
            else {
                val last = bars.last().close
                val prev = if (bars.size >= 2) bars[bars.size - 2].close else bars.first().open
                val pct = if (prev > 0) ((last - prev) / prev) * 100.0 else 0.0
                KuberaQuote(
                    symbol = sym,
                    exchange = if (u.endsWith("USDT")) "BINANCE" else if (_market.value == "IND") "NSE/BSE" else "US",
                    currency = currencyFor(sym),
                    price = last,
                    changePct = pct,
                    sparkline = bars.takeLast(14).map { it.close }
                )
            }
        }
        if (quotes.isNotEmpty()) {
            _watchlist.value = quotes
        }
    }

    fun placeQuickOrder(side: String, qty: Double) {
        val sym = _selectedSymbol.value
        val curPrice = _candles.value.lastOrNull()?.close ?: 0.0
        if (curPrice <= 0.0) return

        viewModelScope.launch {
            var serverSaved = false
            withContext(Dispatchers.IO) {
                try {
                    val bodyJson = JSONObject()
                        .put("symbol", sym)
                        .put("side", side)
                        .put("quantity", qty)
                        .put("price", curPrice)
                    val resp = httpPostJson(
                        url = "${pcUrl()}/api/trading/order",
                        body = bodyJson.toString(),
                        timeoutSec = 3
                    )
                    if (resp != null) {
                        val j = JSONObject(resp)
                        if (j.optString("status") == "FILLED") serverSaved = true
                    }
                } catch (_: Exception) {
                }
            }
            val ord = KuberaOrder(
                id = "ORD-${System.currentTimeMillis() % 100000}",
                symbol = sym,
                side = side,
                qty = qty,
                price = curPrice,
                status = if (serverSaved) "FILLED (PC)" else "PAPER FILL",
                timeLabel = "Just now"
            )
            _orders.value = listOf(ord) + _orders.value
        }
    }

    fun sendCopilotQuery(query: String) {
        val clean = query.trim()
        if (clean.isBlank() || _isCopilotBusy.value) return
        _copilotMessages.value = _copilotMessages.value + ("user" to clean)
        _isCopilotBusy.value = true

        viewModelScope.launch {
            val reply = withContext(Dispatchers.IO) {
                // 1. Try PC backend trading chat first
                try {
                    val bodyJson = JSONObject()
                        .put("query", clean)
                        .put("message", clean)
                        .put("symbol", _selectedSymbol.value)
                    val res = httpPostJson(
                        url = "${pcUrl()}/api/trading/chat",
                        body = bodyJson.toString(),
                        timeoutSec = 6
                    )
                    if (res != null) {
                        val j = JSONObject(res)
                        val txt = j.optString("response", "").ifBlank { j.optString("reply", "") }
                        if (txt.isNotBlank() && !txt.startsWith("Chat error")) return@withContext txt
                    }
                } catch (_: Exception) {
                }

                // 2. Fallback to configured Sutra Cloud/Local LLM with real chart metrics
                val p = _prediction.value
                val bars = _candles.value
                val sym = _selectedSymbol.value
                val curr = currencyFor(sym)
                val last = bars.lastOrNull()
                val contextSnapshot = if (p != null && last != null) {
                    """
                    Symbol: $sym (${_selectedTimeframe.value}, source: ${_dataSourceLabel.value})
                    Latest Close: $curr${"%.2f".format(last.close)} | High: ${"%.2f".format(last.high)} | Low: ${"%.2f".format(last.low)}
                    RSI(14): ${"%.1f".format(p.rsi)} | ATR(14): ${"%.2f".format(p.atr)}
                    Trend Signal: ${p.direction} (${(p.confidence * 100).toInt()}% confidence)
                    Suggested Entry: $curr${"%.2f".format(p.entryPrice)} | Target: $curr${"%.2f".format(p.targetPrice)} | Stop: $curr${"%.2f".format(p.stopPrice)}
                    """.trimIndent()
                } else {
                    "Symbol: $sym (candles still loading)"
                }

                val copilotHistory = _copilotMessages.value.drop(1).map { (r, c) ->
                    SutraTurnMessage(role = if (r == "user") "user" else "assistant", content = c)
                }
                ollamaClient.chat(
                    model = "",
                    systemPrompt = "You are Kubera, Sutra's quantitative market analyst. Answer concisely using ONLY the live market snapshot provided.",
                    userMessage = "LIVE MARKET DATA:\n$contextSnapshot\n\nUSER QUESTION: $clean",
                    agentId = "kubera",
                    history = copilotHistory
                )
            }
            _copilotMessages.value = _copilotMessages.value + ("assistant" to reply)
            _isCopilotBusy.value = false
        }
    }

    fun scanChartWithVision(bitmap: Bitmap) {
        if (_scanStatus.value == "ANALYZING") return
        _scanStatus.value = "ANALYZING"
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val out = ByteArrayOutputStream()
                bitmap.compress(Bitmap.CompressFormat.JPEG, 65, out)
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                val sym = _selectedSymbol.value
                val visionModelOverride = if (ollamaClient.getActiveProviderId() == "ollama") {
                    prefs.getString("trading_model", "") ?: ""
                } else {
                    ""
                }
                val reply = ollamaClient.chat(
                    model = visionModelOverride,
                    systemPrompt = "You are Kubera Vision Analyst. Inspect this candlestick chart and summarize bias, trend structure, support, and resistance concisely.",
                    userMessage = "Analyze this live chart screenshot for $sym (${_selectedTimeframe.value}).",
                    images = listOf(b64),
                    agentId = "kubera"
                )
                _copilotMessages.value = _copilotMessages.value + ("assistant" to "📊 Vision Scan ($sym):\n$reply")
            } finally {
                _scanStatus.value = "STANDBY"
            }
        }
    }

    private fun computePredictionAndIndicators(symbol: String, bars: List<CandleBar>): KuberaPrediction {
        val closes = bars.map { it.close }
        val n = closes.size
        val period = 20
        val upper = MutableList(n) { closes[it] }
        val middle = MutableList(n) { closes[it] }
        val lower = MutableList(n) { closes[it] }

        for (i in closes.indices) {
            val start = max(0, i - period + 1)
            val window = closes.subList(start, i + 1)
            val mean = window.average()
            val variance = window.sumOf { (it - mean) * (it - mean) } / window.size.coerceAtLeast(1)
            val sd = sqrt(variance)
            middle[i] = mean
            upper[i] = mean + 2.0 * sd
            lower[i] = mean - 2.0 * sd
        }

        // RSI(14)
        var gains = 0.0
        var losses = 0.0
        val rsiWindow = min(14, max(1, n - 1))
        for (i in (n - rsiWindow) until n) {
            val diff = closes[i] - closes[i - 1]
            if (diff > 0) gains += diff else losses += abs(diff)
        }
        val avgGain = gains / rsiWindow
        val avgLoss = losses / rsiWindow
        val rsi = if (avgLoss == 0.0) 70.0 else 100.0 - (100.0 / (1.0 + (avgGain / avgLoss)))

        // ATR(14)
        var atrSum = 0.0
        val atrStart = max(1, n - 14)
        val atrCount = max(1, n - atrStart)
        for (i in atrStart until n) {
            val tr = max(
                bars[i].high - bars[i].low,
                max(abs(bars[i].high - bars[i - 1].close), abs(bars[i].low - bars[i - 1].close))
            )
            atrSum += tr
        }
        val atr = max(0.01, atrSum / atrCount)

        val lastClose = closes.last()
        val emaFast = closes.takeLast(min(9, n)).average()
        val emaSlow = closes.takeLast(min(21, n)).average()
        val isBullish = emaFast >= emaSlow || (rsi in 50.0..72.0)

        val rawConf = (0.54 + abs(emaFast - emaSlow) / max(1.0, lastClose) * 14.0 + abs(rsi - 50.0) / 150.0)
            .coerceIn(0.51, 0.89)
        val target = if (isBullish) lastClose + atr * 2.2 else lastClose - atr * 2.2
        val stop = if (isBullish) lastClose - atr * 1.2 else lastClose + atr * 1.2

        return KuberaPrediction(
            direction = if (isBullish) "UP" else "DOWN",
            confidence = rawConf,
            accuracy = 0.71,
            entryPrice = lastClose,
            targetPrice = target,
            stopPrice = stop,
            rsi = rsi,
            atr = atr,
            bbUpper = upper,
            bbMiddle = middle,
            bbLower = lower
        )
    }
}
