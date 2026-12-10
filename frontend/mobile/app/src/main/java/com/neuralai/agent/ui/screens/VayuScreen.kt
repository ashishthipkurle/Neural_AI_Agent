package com.neuralai.agent.ui.screens

import android.content.res.Configuration
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.ui.AgentWorkspaceViewModel
import com.neuralai.agent.ui.theme.SutraTheme

private data class VayuQuickBtn(
    val id: String,
    val label: String,
    val subtitle: String,
    val icon: ImageVector,
    val tint: Color
)

private val vayuQuickControls = listOf(
    VayuQuickBtn("torch", "Flashlight", "Toggle camera LED", Icons.Default.FlashlightOn, Color(0xFFD97706)),
    VayuQuickBtn("vol_up", "Volume +", "Raise media audio", Icons.Default.VolumeUp, Color(0xFF2563EB)),
    VayuQuickBtn("vol_down", "Volume -", "Lower media audio", Icons.Default.VolumeDown, Color(0xFF2563EB)),
    VayuQuickBtn("mute", "Mute Audio", "Silence media stream", Icons.Default.VolumeOff, Color(0xFFDC2626)),
    VayuQuickBtn("wifi", "Wi-Fi", "Open Wi-Fi controls", Icons.Default.Wifi, Color(0xFF0F9D74)),
    VayuQuickBtn("bluetooth", "Bluetooth", "Open paired devices", Icons.Default.Bluetooth, Color(0xFF5B46E8)),
    VayuQuickBtn("play_pause", "Play / Pause", "Toggle active track", Icons.Default.PauseCircle, Color(0xFF9333EA)),
    VayuQuickBtn("camera", "Quick Shot", "Launch camera intent", Icons.Default.PhotoCamera, Color(0xFF0891B2))
)

@Composable
fun VayuScreen(
    viewModel: AgentWorkspaceViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val accent = Color(0xFFB45309)
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val steps by viewModel.vayuSteps.collectAsState()
    val messages by viewModel.vayuMessages.collectAsState()
    val isBusy by viewModel.isVayuBusy.collectAsState()
    val accService by viewModel.isAccessibilityReady.collectAsState()

    var selectedTab by remember { mutableIntStateOf(0) } // 0 = Controls & Steps, 1 = Command Console
    var goalInput by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    val accEnabled = accService != null

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        SutraHeroBanner(
            title = "Vayu",
            subtitle = "Autonomous Device Actions & Hardware Controls",
            accent = accent,
            icon = Icons.Default.Bolt,
            badgeLabel = "AUTOMATION",
            isBusy = isBusy,
            onClear = { viewModel.clearVayuLogs() },
            trailingAction = {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = if (accEnabled) colors.success.copy(alpha = 0.14f) else accent.copy(alpha = 0.14f),
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { viewModel.openAccessibilitySettings() }
                ) {
                    Text(
                        text = if (accEnabled) "UI Bridge On" else "Enable Bridge",
                        color = if (accEnabled) colors.success else accent,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            },
            bottomStats = {
                SutraTelemetryPill(
                    label = "ACCESSIBILITY",
                    value = if (accEnabled) "Active" else "Off (Tap Enable)",
                    accent = if (accEnabled) colors.success else colors.warning,
                    modifier = Modifier.weight(1f)
                )
                SutraTelemetryPill(
                    label = "STEPS LOGGED",
                    value = "${steps.size}",
                    accent = accent,
                    modifier = Modifier.widthIn(min = 90.dp)
                )
            }
        )

        if (!isLandscape) {
            SutraSegmentedTabs(
                tabs = listOf("Controls & Plan", "Execution Console"),
                selectedIndex = selectedTab,
                accent = accent,
                onSelect = { selectedTab = it }
            )
        }

        if (isLandscape) {
            Row(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                VayuControlsAndStepsPane(
                    steps = steps,
                    accent = accent,
                    onQuickAction = { viewModel.executeVayuQuickAction(it) },
                    modifier = Modifier.weight(1f).fillMaxHeight()
                )
                VayuConsolePane(
                    messages = messages,
                    listState = listState,
                    accent = accent,
                    goalInput = goalInput,
                    onGoalChange = { goalInput = it },
                    isBusy = isBusy,
                    onSend = {
                        val g = goalInput
                        goalInput = ""
                        viewModel.sendVayuGoal(g)
                    },
                    onCopy = {
                        clipboard.setText(AnnotatedString(it))
                        Toast.makeText(context, "Copied output", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.weight(1.2f).fillMaxHeight()
                )
            }
        } else {
            if (selectedTab == 0) {
                VayuControlsAndStepsPane(
                    steps = steps,
                    accent = accent,
                    onQuickAction = { viewModel.executeVayuQuickAction(it) },
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
                AgentPromptBar(
                    value = goalInput,
                    onValueChange = { goalInput = it },
                    placeholder = "Command Vayu (e.g. Open Chrome and search news)...",
                    accent = accent,
                    isBusy = isBusy,
                    onSend = {
                        val g = goalInput
                        goalInput = ""
                        viewModel.sendVayuGoal(g)
                    }
                )
            } else {
                VayuConsolePane(
                    messages = messages,
                    listState = listState,
                    accent = accent,
                    goalInput = goalInput,
                    onGoalChange = { goalInput = it },
                    isBusy = isBusy,
                    onSend = {
                        val g = goalInput
                        goalInput = ""
                        viewModel.sendVayuGoal(g)
                    },
                    onCopy = {
                        clipboard.setText(AnnotatedString(it))
                        Toast.makeText(context, "Copied output", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun VayuControlsAndStepsPane(
    steps: List<com.neuralai.agent.ui.VayuActionStep>,
    accent: Color,
    onQuickAction: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    LazyColumn(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        item {
            Text(
                "QUICK HARDWARE & SYSTEM ACTIONS",
                color = colors.inkMuted,
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 0.8.sp,
                modifier = Modifier.padding(horizontal = 2.dp)
            )
        }

        // 2-column Grid rows inside LazyColumn
        items(vayuQuickControls.chunked(2)) { pair ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                pair.forEach { btn ->
                    Surface(
                        shape = RoundedCornerShape(15.dp),
                        color = colors.surface,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(15.dp))
                            .clickable { onQuickAction(btn.id) }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(btn.tint.copy(alpha = 0.14f)),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(btn.icon, null, tint = btn.tint, modifier = Modifier.size(18.dp))
                            }
                            Column {
                                Text(btn.label, color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                Text(btn.subtitle, color = colors.inkMuted, fontSize = 10.sp, maxLines = 1)
                            }
                        }
                    }
                }
            }
        }

        if (steps.isNotEmpty()) {
            item {
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    "RECENT ACTION TIMELINE",
                    color = accent,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.8.sp,
                    modifier = Modifier.padding(horizontal = 2.dp)
                )
            }

            items(steps.takeLast(6).reversed(), key = { it.id }) { step ->
                Surface(
                    shape = RoundedCornerShape(13.dp),
                    color = colors.surface,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        when (step.status) {
                            "done" -> Icon(Icons.Default.CheckCircle, null, tint = colors.success, modifier = Modifier.size(16.dp))
                            "running" -> CircularProgressIndicator(strokeWidth = 2.dp, color = accent, modifier = Modifier.size(15.dp))
                            else -> Icon(Icons.Default.Error, null, tint = colors.danger, modifier = Modifier.size(16.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(step.label, color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            if (step.detail.isNotBlank()) {
                                Text(step.detail, color = colors.inkMuted, fontSize = 11.sp, maxLines = 2)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun VayuConsolePane(
    messages: List<com.neuralai.agent.ui.AgentConsoleMsg>,
    listState: androidx.compose.foundation.lazy.LazyListState,
    accent: Color,
    goalInput: String,
    onGoalChange: (String) -> Unit,
    isBusy: Boolean,
    onSend: () -> Unit,
    onCopy: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = colors.surfaceAlt.copy(alpha = 0.5f),
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.weight(1f).fillMaxWidth()
        ) {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(messages, key = { it.id }) { msg ->
                    AgentConsoleBubble(msg = msg, accent = accent, onCopy = onCopy)
                }
            }
        }

        AgentPromptBar(
            value = goalInput,
            onValueChange = onGoalChange,
            placeholder = "Command Vayu to automate a phone task...",
            accent = accent,
            isBusy = isBusy,
            onSend = onSend
        )
    }
}
