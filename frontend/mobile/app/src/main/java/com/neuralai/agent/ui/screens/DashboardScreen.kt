package com.neuralai.agent.ui.screens

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.services.AccessibilityControlService
import com.neuralai.agent.services.WakeWordService
import com.neuralai.agent.ui.MainViewModel
import com.neuralai.agent.ui.SettingsViewModel
import com.neuralai.agent.ui.theme.SutraTheme
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DashboardScreen(
    onBack: () -> Unit,
    mainViewModel: MainViewModel = hiltViewModel(),
    settingsViewModel: SettingsViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val context = LocalContext.current

    val aiState by mainViewModel.aiState.collectAsState()
    val systemStatus by mainViewModel.systemStatus.collectAsState()
    val chatSessions by mainViewModel.chatSessions.collectAsState()
    val messages by mainViewModel.messages.collectAsState()
    val isWakeListening by mainViewModel.isWakeListening.collectAsState()
    val accService by AccessibilityControlService.instance.collectAsState()

    val routingMode by settingsViewModel.routingMode.collectAsState()
    val activeProvider by settingsViewModel.activeProviderId.collectAsState()
    val activeModel by settingsViewModel.activeModel.collectAsState()
    val tradingApiUrl by settingsViewModel.tradingApiUrl.collectAsState()

    var selectedTab by remember { mutableIntStateOf(0) }

    val memoryInfo = remember {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am?.getMemoryInfo(mi)
        val totalGb = mi.totalMem / (1024.0 * 1024.0 * 1024.0)
        val availGb = mi.availMem / (1024.0 * 1024.0 * 1024.0)
        val usedPct = if (mi.totalMem > 0) ((mi.totalMem - mi.availMem) * 100.0 / mi.totalMem).roundToInt() else 0
        Triple(availGb, totalGb, usedPct)
    }

    Scaffold(
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        Text(
                            "System Analysis & Dashboard",
                            color = colors.ink,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 16.sp
                        )
                    },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = colors.brand)
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.surface)
                )
                HorizontalDivider(color = colors.border, thickness = 1.dp)
            }
        },
        containerColor = colors.background
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            SutraHeroBanner(
                title = "Sutra Runtime",
                subtitle = "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}",
                accent = colors.brand,
                icon = Icons.Default.MonitorHeart,
                badgeLabel = aiState.name,
                bottomStats = {
                    SutraTelemetryPill("RAM USED", "${memoryInfo.third}%", colors.brand, Modifier.weight(1f))
                    SutraTelemetryPill("CPU CORES", "${Runtime.getRuntime().availableProcessors()}", colors.success, Modifier.weight(0.8f))
                    SutraTelemetryPill("CHATS", "${chatSessions.size}", Color(0xFF0284C7), Modifier.weight(0.8f))
                }
            )

            SutraSegmentedTabs(
                tabs = listOf("Engine & LLM", "Device Health", "Sessions", "PC Relay"),
                selectedIndex = selectedTab,
                accent = colors.brand,
                onSelect = { selectedTab = it }
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                when (selectedTab) {
                    0 -> {
                        DashGlassCard("Unified LLM Routing", Icons.Default.AutoAwesome, colors.brand) {
                            DashKeyVal("Routing Strategy", routingMode.uppercase())
                            DashKeyVal("Active Provider", activeProvider)
                            DashKeyVal("Active Model", activeModel)
                            DashKeyVal("Runtime Status", systemStatus)
                        }
                        DashGlassCard("Agent Roster Status", Icons.Default.Hub, Color(0xFF0F9D74)) {
                            DashKeyVal("Indra (Home Core)", "Online · Sutra Globe")
                            DashKeyVal("Kubera (Markets)", "Live OHLCV + Copilot")
                            DashKeyVal("Shilpi (Code IDE)", "3-Pane Editor + Diffs")
                            DashKeyVal("Vajra / Vayu / Setu / Vani", "Dedicated Workbenches Active")
                        }
                    }

                    1 -> {
                        DashGlassCard("Hardware & Memory Telemetry", Icons.Default.Memory, Color(0xFF2563EB)) {
                            DashKeyVal("Available RAM", "${"%.2f".format(memoryInfo.first)} GB / ${"%.2f".format(memoryInfo.second)} GB")
                            DashKeyVal("CPU Logical Cores", "${Runtime.getRuntime().availableProcessors()}")
                            DashKeyVal("Device Model", "${Build.MANUFACTURER} ${Build.MODEL}")
                            DashKeyVal("Android SDK", "API ${Build.VERSION.SDK_INT} (${Build.VERSION.RELEASE})")
                        }
                        DashGlassCard("Background Services", Icons.Default.SettingsApplications, Color(0xFFD97706)) {
                            DashKeyVal("Wake Word Listener", if (isWakeListening) "Running (24/7)" else "Standby")
                            DashKeyVal("UI Accessibility Bridge", if (accService != null) "Connected" else "Disabled")
                            DashKeyVal("Voice Service", if (WakeWordService.isServiceRunning.collectAsState().value) "Active" else "Idle")
                        }
                    }

                    2 -> {
                        DashGlassCard("Conversation Storage (Room DB v2)", Icons.Default.History, colors.brand) {
                            DashKeyVal("Saved Threads", "${chatSessions.size}")
                            DashKeyVal("Current Thread Msgs", "${messages.size}")
                            if (chatSessions.isNotEmpty()) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text("Latest Threads:", color = colors.inkMuted, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                                chatSessions.take(5).forEach { sess ->
                                    Text(
                                        "• ${sess.title} (${sess.messageCount} msgs)",
                                        color = colors.inkSecondary,
                                        fontSize = 11.sp
                                    )
                                }
                            }
                        }
                    }

                    else -> {
                        DashGlassCard("Desktop Sutra Backend Relay", Icons.Default.Computer, Color(0xFF0F9D74)) {
                            DashKeyVal("Configured PC Host", tradingApiUrl)
                            DashKeyVal("Kubera Fallback", "Direct Yahoo / Binance Live")
                            DashKeyVal("Notifications / Telegram", "Configured via Desktop Backend")
                            Spacer(modifier = Modifier.height(6.dp))
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = colors.danger.copy(alpha = 0.12f),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(10.dp))
                                    .clickable { mainViewModel.clearAllMessages() }
                            ) {
                                Text(
                                    "Reset All Stored Chat History",
                                    color = colors.danger,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DashGlassCard(
    title: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    accent: Color,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(icon, null, tint = accent, modifier = Modifier.size(16.dp))
                Text(title, color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
            content()
        }
    }
}

@Composable
private fun DashKeyVal(label: String, value: String) {
    val colors = SutraTheme.colors
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = colors.inkMuted, fontSize = 12.sp)
        Text(value, color = colors.ink, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
    }
}
