package com.neuralai.agent.ui.screens

import android.content.res.Configuration
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.ui.CandleBar
import com.neuralai.agent.ui.KuberaPortfolio
import com.neuralai.agent.ui.KuberaPrediction
import com.neuralai.agent.ui.TradingViewModel
import com.neuralai.agent.ui.theme.SutraTheme
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

private enum class KuberaTab(val label: String) {
    WATCHLIST("Watchlist"),
    SYSTEM("System"),
    ORDERS("Orders"),
    INTEL("Intel"),
    COPILOT("Copilot")
}

@Composable
fun TradingScreen(
    @Suppress("UNUSED_PARAMETER") onBack: () -> Unit,
    viewModel: TradingViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val market by viewModel.market.collectAsState()
    val selectedSymbol by viewModel.selectedSymbol.collectAsState()
    val selectedTimeframe by viewModel.selectedTimeframe.collectAsState()
    val candles by viewModel.candles.collectAsState()
    val prediction by viewModel.prediction.collectAsState()
    val portfolio by viewModel.portfolio.collectAsState()
    val watchlist by viewModel.watchlist.collectAsState()
    val orders by viewModel.orders.collectAsState()
    val intelScores by viewModel.intelligenceScores.collectAsState()
    val copilotMessages by viewModel.copilotMessages.collectAsState()
    val isLoading by viewModel.isLoading.collectAsState()
    val isCopilotBusy by viewModel.isCopilotBusy.collectAsState()
    val dataSource by viewModel.dataSourceLabel.collectAsState()
    val errorBanner by viewModel.errorBanner.collectAsState()

    var activeTab by remember { mutableStateOf(KuberaTab.WATCHLIST) }
    var symbolSearch by remember(selectedSymbol) { mutableStateOf(selectedSymbol) }
    var selectedCandleIdx by remember(candles.size, selectedSymbol) { mutableStateOf(candles.lastIndex) }

    val currency = if (market == "IND" && !selectedSymbol.endsWith("USDT")) "₹" else "$"
    val symbolList = if (market == "IND") viewModel.indSymbols else viewModel.usaSymbols

    val lastBar = candles.lastOrNull()
    val prevBar = if (candles.size >= 2) candles[candles.size - 2] else null
    val pricePct = if (lastBar != null && prevBar != null && prevBar.close > 0) {
        ((lastBar.close - prevBar.close) / prevBar.close) * 100.0
    } else 0.0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        // 1. Desktop-parity Kubera Terminal Header
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(9.dp)
                                .clip(CircleShape)
                                .background(colors.success)
                        )
                        Text("Kubera Trading", color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                        Surface(shape = RoundedCornerShape(6.dp), color = Color(0xFF0284C7).copy(alpha = 0.14f)) {
                            Text(
                                "PRO",
                                color = Color(0xFF0284C7),
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                            )
                        }
                        Surface(
                            shape = RoundedCornerShape(9.dp),
                            color = colors.surfaceAlt,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .clip(RoundedCornerShape(9.dp))
                                .clickable { viewModel.setMarket(if (market == "IND") "USA" else "IND") }
                        ) {
                            Text(
                                text = if (market == "IND") "India (NSE/BSE)" else "USA / Crypto",
                                color = colors.ink,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                            )
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(dataSource, color = colors.inkMuted, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                        Surface(
                            shape = RoundedCornerShape(9.dp),
                            color = colors.surfaceAlt,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .size(28.dp)
                                .clip(RoundedCornerShape(9.dp))
                                .clickable { viewModel.refreshAll() }
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                if (isLoading) {
                                    CircularProgressIndicator(strokeWidth = 2.dp, color = colors.brand, modifier = Modifier.size(13.dp))
                                } else {
                                    Icon(Icons.Default.Refresh, "Refresh", tint = colors.ink, modifier = Modifier.size(14.dp))
                                }
                            }
                        }
                    }
                }

                // Symbol quick chips + Custom Ticker input + Timeframe switcher
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.surfaceAlt,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier.width(124.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Default.Search, null, tint = colors.inkMuted, modifier = Modifier.size(13.dp))
                            BasicTextField(
                                value = symbolSearch,
                                onValueChange = { symbolSearch = it },
                                singleLine = true,
                                textStyle = TextStyle(color = colors.ink, fontSize = 11.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold),
                                cursorBrush = SolidColor(colors.brand),
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                keyboardActions = KeyboardActions(onSearch = { viewModel.selectSymbol(symbolSearch) }),
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }

                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        symbolList.forEach { sym ->
                            val selected = sym.equals(selectedSymbol, ignoreCase = true)
                            Surface(
                                shape = RoundedCornerShape(9.dp),
                                color = if (selected) colors.brand else colors.surfaceAlt,
                                border = BorderStroke(1.dp, if (selected) colors.brand else colors.border),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(9.dp))
                                    .clickable { viewModel.selectSymbol(sym) }
                            ) {
                                Text(
                                    text = sym,
                                    color = if (selected) Color.White else colors.ink,
                                    fontSize = 10.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        // 2. KPI Summary Row + AI Prediction Strip
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            KuberaKpiChip("Spot ($selectedSymbol)", if (lastBar != null) "$currency${"%.2f".format(lastBar.close)}" else "--", if (pricePct >= 0) "${"+"}${"%.2f".format(pricePct)}%" else "${"%.2f".format(pricePct)}%", pricePct >= 0)
            KuberaKpiChip("Equity", "$currency${"%.0f".format(portfolio.equity)}", portfolio.mode, true)
            KuberaKpiChip("P&L", "${if (portfolio.totalPnl >= 0) "+" else "-"}$currency${"%.2f".format(abs(portfolio.totalPnl))}", "${portfolio.openPositions} pos", portfolio.totalPnl >= 0)
            KuberaKpiChip("Risk", portfolio.riskMode, "${"%.1f".format(portfolio.drawdownPct * 100)}% DD", portfolio.riskMode == "NORMAL")
            if (prediction != null) {
                val p = prediction!!
                KuberaKpiChip(
                    label = "AI Forecast",
                    value = if (p.direction == "UP") "BULL ${(p.confidence * 100).toInt()}%" else "BEAR ${(p.confidence * 100).toInt()}%",
                    sub = "Tgt $currency${"%.1f".format(p.targetPrice)}",
                    positive = p.direction == "UP"
                )
            }
        }

        if (errorBanner != null) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = colors.danger.copy(alpha = 0.12f),
                border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.3f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(errorBanner!!, color = colors.danger, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
            }
        }

        // 3. Main Body: Desktop Split Row in Landscape, Chart + Tabbed Workbench in Portrait
        if (isLandscape) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                KuberaChartCard(
                    symbol = selectedSymbol,
                    currency = currency,
                    timeframe = selectedTimeframe,
                    timeframes = viewModel.timeframes,
                    candles = candles,
                    prediction = prediction,
                    selectedIdx = selectedCandleIdx,
                    onSelectIdx = { selectedCandleIdx = it },
                    onSelectTimeframe = { viewModel.selectTimeframe(it) },
                    modifier = Modifier
                        .weight(1.45f)
                        .fillMaxHeight()
                )
                KuberaRightWorkbench(
                    activeTab = activeTab,
                    onSelectTab = { activeTab = it },
                    viewModel = viewModel,
                    portfolio = portfolio,
                    prediction = prediction,
                    currency = currency,
                    intelScores = intelScores,
                    watchlist = watchlist,
                    orders = orders,
                    copilotMessages = copilotMessages,
                    isCopilotBusy = isCopilotBusy,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                )
            }
        } else {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                KuberaChartCard(
                    symbol = selectedSymbol,
                    currency = currency,
                    timeframe = selectedTimeframe,
                    timeframes = viewModel.timeframes,
                    candles = candles,
                    prediction = prediction,
                    selectedIdx = selectedCandleIdx,
                    onSelectIdx = { selectedCandleIdx = it },
                    onSelectTimeframe = { viewModel.selectTimeframe(it) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(260.dp)
                )
                KuberaRightWorkbench(
                    activeTab = activeTab,
                    onSelectTab = { activeTab = it },
                    viewModel = viewModel,
                    portfolio = portfolio,
                    prediction = prediction,
                    currency = currency,
                    intelScores = intelScores,
                    watchlist = watchlist,
                    orders = orders,
                    copilotMessages = copilotMessages,
                    isCopilotBusy = isCopilotBusy,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun KuberaKpiChip(label: String, value: String, sub: String, positive: Boolean) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border)
    ) {
        Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp)) {
            Text(label, color = colors.inkMuted, fontSize = 9.sp, fontWeight = FontWeight.Medium)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(value, color = colors.ink, fontSize = 13.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                Text(
                    sub,
                    color = if (positive) colors.success else colors.danger,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun KuberaChartCard(
    symbol: String,
    currency: String,
    timeframe: String,
    timeframes: List<String>,
    candles: List<CandleBar>,
    prediction: KuberaPrediction?,
    selectedIdx: Int,
    onSelectIdx: (Int) -> Unit,
    onSelectTimeframe: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    val focusIdx = selectedIdx.coerceIn(0, (candles.size - 1).coerceAtLeast(0))
    val focusCandle = candles.getOrNull(focusIdx)

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        modifier = modifier
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Chart header + OHLC readout + timeframe switcher
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("$symbol · $timeframe", color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                        if (prediction != null) {
                            Text("RSI ${"%.1f".format(prediction.rsi)}", color = Color(0xFF0284C7), fontSize = 10.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    if (focusCandle != null) {
                        Text(
                            "O ${"%.2f".format(focusCandle.open)}  H ${"%.2f".format(focusCandle.high)}  L ${"%.2f".format(focusCandle.low)}  C $currency${"%.2f".format(focusCandle.close)}",
                            color = colors.inkMuted,
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    timeframes.forEach { tf ->
                        val active = tf == timeframe
                        Surface(
                            shape = RoundedCornerShape(7.dp),
                            color = if (active) colors.brand else colors.surfaceAlt,
                            modifier = Modifier
                                .clip(RoundedCornerShape(7.dp))
                                .clickable { onSelectTimeframe(tf) }
                        ) {
                            Text(
                                tf,
                                color = if (active) Color.White else colors.inkMuted,
                                fontSize = 10.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp)
                            )
                        }
                    }
                }
            }

            HorizontalDivider(color = colors.border, thickness = 1.dp)

            if (candles.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Loading live market candles...", color = colors.inkMuted, fontSize = 12.sp)
                }
            } else {
                val upColor = Color(0xFF0F9D74)
                val downColor = Color(0xFFE5484D)
                val bbColor = Color(0xFF0284C7)

                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 10.dp, vertical = 10.dp)
                        .pointerInput(candles.size) {
                            detectHorizontalDragGestures { change, _ ->
                                val w = size.width.toFloat().coerceAtLeast(1f)
                                val ratio = (change.position.x / w).coerceIn(0f, 1f)
                                val idx = (ratio * (candles.size - 1)).toInt()
                                onSelectIdx(idx)
                            }
                        }
                ) {
                    val W = size.width
                    val H = size.height
                    if (W <= 0f || H <= 0f) return@Canvas

                    val visible = candles.takeLast(65)
                    val offsetCount = candles.size - visible.size
                    val minLow = visible.minOf { it.low }
                    val maxHigh = visible.maxOf { it.high }
                    val pad = max(0.01, (maxHigh - minLow) * 0.08)
                    val lo = minLow - pad
                    val hi = maxHigh + pad
                    val range = max(0.0001, hi - lo)

                    fun yFor(v: Double): Float = (H - ((v - lo) / range) * H).toFloat()

                    // Grid lines
                    for (g in 1..3) {
                        val gy = H * (g / 4f)
                        drawLine(
                            color = colors.border,
                            start = Offset(0f, gy),
                            end = Offset(W, gy),
                            strokeWidth = 1f
                        )
                    }

                    // Bollinger upper & lower bands
                    if (prediction != null && prediction.bbUpper.size == candles.size) {
                        val upPath = Path()
                        val loPath = Path()
                        visible.forEachIndexed { idx, _ ->
                            val x = (idx + 0.5f) * (W / visible.size)
                            val uy = yFor(prediction.bbUpper[offsetCount + idx])
                            val ly = yFor(prediction.bbLower[offsetCount + idx])
                            if (idx == 0) {
                                upPath.moveTo(x, uy)
                                loPath.moveTo(x, ly)
                            } else {
                                upPath.lineTo(x, uy)
                                loPath.lineTo(x, ly)
                            }
                        }
                        drawPath(upPath, color = bbColor.copy(alpha = 0.55f), style = Stroke(width = 1.6f))
                        drawPath(loPath, color = bbColor.copy(alpha = 0.55f), style = Stroke(width = 1.6f))
                    }

                    // Candlesticks
                    val slotW = W / visible.size
                    val bodyW = max(2.5f, slotW * 0.62f)
                    visible.forEachIndexed { i, c ->
                        val cx = (i + 0.5f) * slotW
                        val candleColor = if (c.close >= c.open) upColor else downColor
                        val yH = yFor(c.high)
                        val yL = yFor(c.low)
                        drawLine(
                            color = candleColor,
                            start = Offset(cx, yH),
                            end = Offset(cx, yL),
                            strokeWidth = 1.6f
                        )
                        val yO = yFor(c.open)
                        val yC = yFor(c.close)
                        val top = min(yO, yC)
                        val height = max(2f, abs(yC - yO))
                        drawRect(
                            color = candleColor,
                            topLeft = Offset(cx - bodyW / 2f, top),
                            size = Size(bodyW, height)
                        )
                    }

                    // Target & Stop horizontal reference lines
                    if (prediction != null) {
                        val dash = PathEffect.dashPathEffect(floatArrayOf(10f, 8f), 0f)
                        val ty = yFor(prediction.targetPrice)
                        if (ty in 0f..H) {
                            drawLine(upColor.copy(alpha = 0.7f), Offset(0f, ty), Offset(W, ty), strokeWidth = 1.5f, pathEffect = dash)
                        }
                        val sy = yFor(prediction.stopPrice)
                        if (sy in 0f..H) {
                            drawLine(downColor.copy(alpha = 0.7f), Offset(0f, sy), Offset(W, sy), strokeWidth = 1.5f, pathEffect = dash)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun KuberaRightWorkbench(
    activeTab: KuberaTab,
    onSelectTab: (KuberaTab) -> Unit,
    viewModel: TradingViewModel,
    portfolio: KuberaPortfolio,
    prediction: KuberaPrediction?,
    currency: String,
    intelScores: Map<String, Double>,
    watchlist: List<com.neuralai.agent.ui.KuberaQuote>,
    orders: List<com.neuralai.agent.ui.KuberaOrder>,
    copilotMessages: List<Pair<String, String>>,
    isCopilotBusy: Boolean,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    var qtyText by remember { mutableStateOf("1") }
    var copilotInput by remember { mutableStateOf("") }
    val chatScroll = rememberLazyListState()

    LaunchedEffect(copilotMessages.size) {
        if (copilotMessages.isNotEmpty()) {
            chatScroll.animateScrollToItem(copilotMessages.lastIndex)
        }
    }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        modifier = modifier
    ) {
        Column(modifier = Modifier.fillMaxSize().padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                KuberaTab.entries.forEach { tab ->
                    val active = activeTab == tab
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (active) colors.brand else colors.surfaceAlt,
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onSelectTab(tab) }
                    ) {
                        Text(
                            tab.label,
                            color = if (active) Color.White else colors.inkSecondary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                        )
                    }
                }
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (activeTab) {
                    KuberaTab.WATCHLIST -> {
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(watchlist) { q ->
                                val up = q.changePct >= 0
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.surfaceAlt,
                                    border = BorderStroke(1.dp, colors.border),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable { viewModel.selectSymbol(q.symbol) }
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Column {
                                            Text(q.symbol, color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                                            Text(q.exchange, color = colors.inkMuted, fontSize = 10.sp)
                                        }
                                        Column(horizontalAlignment = Alignment.End) {
                                            Text("${q.currency}${"%.2f".format(q.price)}", color = colors.ink, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                                            Text(
                                                "${if (up) "+" else ""}${"%.2f".format(q.changePct)}%",
                                                color = if (up) colors.success else colors.danger,
                                                fontSize = 10.sp,
                                                fontFamily = FontFamily.Monospace,
                                                fontWeight = FontWeight.SemiBold
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    KuberaTab.SYSTEM -> {
                        Column(
                            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = colors.surfaceAlt,
                                border = BorderStroke(1.dp, colors.border),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text("ENGINE & RISK TELEMETRY", color = colors.brand, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                    SystemMetricRow("Engine Mode", portfolio.mode)
                                    SystemMetricRow("Risk Status", portfolio.riskMode)
                                    SystemMetricRow("Broker Feed", if (portfolio.brokerLive) "CONNECTED" else "LIVE FALLBACK")
                                    SystemMetricRow("Open Positions", "${portfolio.openPositions}")
                                    if (prediction != null) {
                                        SystemMetricRow("ATR(14)", "$currency${"%.2f".format(prediction.atr)}")
                                        SystemMetricRow("RSI(14)", "${"%.1f".format(prediction.rsi)}")
                                    }
                                }
                            }
                        }
                    }

                    KuberaTab.ORDERS -> {
                        Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = colors.surfaceAlt,
                                border = BorderStroke(1.dp, colors.border),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text("Quick Order", color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Text("Qty", color = colors.inkMuted, fontSize = 11.sp)
                                            Surface(shape = RoundedCornerShape(8.dp), color = colors.surface, border = BorderStroke(1.dp, colors.border)) {
                                                BasicTextField(
                                                    value = qtyText,
                                                    onValueChange = { qtyText = it },
                                                    singleLine = true,
                                                    textStyle = TextStyle(color = colors.ink, fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                                                    modifier = Modifier.width(56.dp).padding(horizontal = 8.dp, vertical = 4.dp)
                                                )
                                            }
                                        }
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Button(
                                            onClick = { viewModel.placeQuickOrder("BUY", qtyText.toDoubleOrNull() ?: 1.0) },
                                            colors = ButtonDefaults.buttonColors(containerColor = colors.success, contentColor = Color.White),
                                            shape = RoundedCornerShape(10.dp),
                                            modifier = Modifier.weight(1f)
                                        ) { Text("BUY MKT", fontSize = 11.sp, fontWeight = FontWeight.Bold) }
                                        Button(
                                            onClick = { viewModel.placeQuickOrder("SELL", qtyText.toDoubleOrNull() ?: 1.0) },
                                            colors = ButtonDefaults.buttonColors(containerColor = colors.danger, contentColor = Color.White),
                                            shape = RoundedCornerShape(10.dp),
                                            modifier = Modifier.weight(1f)
                                        ) { Text("SELL MKT", fontSize = 11.sp, fontWeight = FontWeight.Bold) }
                                    }
                                }
                            }
                            LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                items(orders) { ord ->
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = colors.surfaceAlt,
                                        border = BorderStroke(1.dp, colors.border),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Column {
                                                Text("${ord.side} ${ord.qty} ${ord.symbol}", color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                                                Text(ord.status, color = colors.inkMuted, fontSize = 10.sp)
                                            }
                                            Text("$currency${"%.2f".format(ord.price)}", color = colors.ink, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    KuberaTab.INTEL -> {
                        Column(
                            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            intelScores.forEach { (k, v) ->
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(k.replace('_', ' ').uppercase(), color = colors.inkSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                                        Text("${(v * 100).toInt()}%", color = colors.ink, fontSize = 11.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                                    }
                                    LinearProgressIndicator(
                                        progress = { v.toFloat().coerceIn(0f, 1f) },
                                        color = colors.brand,
                                        trackColor = colors.surfaceAlt,
                                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(CircleShape)
                                    )
                                }
                            }
                        }
                    }

                    KuberaTab.COPILOT -> {
                        Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            LazyColumn(
                                state = chatScroll,
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                items(copilotMessages) { (role, msg) ->
                                    val isUser = role == "user"
                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = if (isUser) colors.brand else colors.surfaceAlt,
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Text(
                                            msg,
                                            color = if (isUser) Color.White else colors.ink,
                                            fontSize = 11.sp,
                                            lineHeight = 16.sp,
                                            modifier = Modifier.padding(10.dp)
                                        )
                                    }
                                }
                            }
                            AgentPromptBar(
                                value = copilotInput,
                                onValueChange = { copilotInput = it },
                                placeholder = "Ask Kubera Copilot...",
                                accent = colors.brand,
                                isBusy = isCopilotBusy,
                                onSend = {
                                    val q = copilotInput
                                    copilotInput = ""
                                    viewModel.sendCopilotQuery(q)
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SystemMetricRow(label: String, value: String) {
    val colors = SutraTheme.colors
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = colors.inkMuted, fontSize = 11.sp)
        Text(value, color = colors.ink, fontSize = 11.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
    }
}
