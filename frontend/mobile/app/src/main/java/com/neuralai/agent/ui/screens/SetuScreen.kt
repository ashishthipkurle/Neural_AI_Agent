package com.neuralai.agent.ui.screens

import android.content.res.Configuration
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.neuralai.agent.ui.AgentWorkspaceViewModel
import com.neuralai.agent.ui.theme.SutraTheme

@Composable
fun SetuScreen(
    viewModel: AgentWorkspaceViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val accent = Color(0xFFA16207)
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val activeName by viewModel.activeTemplateName.collectAsState()
    val activeCron by viewModel.activeCron.collectAsState()
    val nodes by viewModel.setuNodes.collectAsState()
    val logs by viewModel.setuLogs.collectAsState()
    val isRunning by viewModel.isSetuRunning.collectAsState()

    var selectedTab by remember { mutableIntStateOf(0) } // 0 = Flow Canvas, 1 = Execution Logs
    var goalInput by remember { mutableStateOf("") }
    var showAddStepDialog by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        SutraHeroBanner(
            title = "Setu",
            subtitle = activeName,
            accent = accent,
            icon = Icons.Default.Hub,
            badgeLabel = "WORKFLOW",
            isBusy = isRunning,
            trailingAction = {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.surfaceAlt,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(enabled = !isRunning) { showAddStepDialog = true }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp)
                        ) {
                            Icon(Icons.Default.Add, null, tint = colors.ink, modifier = Modifier.size(14.dp))
                            Text("Node", color = colors.ink, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (isRunning) accent.copy(alpha = 0.25f) else accent,
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(enabled = !isRunning) { viewModel.runSetuPipeline() }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Default.PlayArrow, null, tint = Color.White, modifier = Modifier.size(14.dp))
                            Text(if (isRunning) "Running" else "Execute", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            bottomStats = {
                SutraTelemetryPill("CRON", activeCron, accent, Modifier.weight(1f))
                SutraTelemetryPill("NODES", "${nodes.size} steps", colors.ink, Modifier.widthIn(min = 76.dp))
                SutraTelemetryPill("LOGS", "${logs.size}", colors.brand, Modifier.widthIn(min = 66.dp))
            }
        )

        // Preset Workflow Templates Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            viewModel.setuTemplates.forEach { tpl ->
                val selected = tpl.name == activeName
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (selected) accent else colors.surface,
                    border = BorderStroke(1.dp, if (selected) accent else colors.border),
                    modifier = Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .clickable(enabled = !isRunning) { viewModel.selectSetuTemplate(tpl) }
                ) {
                    Text(
                        text = tpl.name,
                        color = if (selected) Color.White else colors.ink,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                    )
                }
            }
        }

        if (!isLandscape) {
            SutraSegmentedTabs(
                tabs = listOf("Pipeline Canvas", "Execution Output (${logs.size})"),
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
                SetuPipelineCanvas(
                    nodes = nodes,
                    isRunning = isRunning,
                    onRemove = { viewModel.removeSetuStep(it) },
                    modifier = Modifier.weight(1.1f).fillMaxHeight()
                )
                SetuLogsPane(
                    logs = logs,
                    accent = accent,
                    modifier = Modifier.weight(1f).fillMaxHeight()
                )
            }
        } else {
            if (selectedTab == 0) {
                SetuPipelineCanvas(
                    nodes = nodes,
                    isRunning = isRunning,
                    onRemove = { viewModel.removeSetuStep(it) },
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
            } else {
                SetuLogsPane(
                    logs = logs,
                    accent = accent,
                    modifier = Modifier.weight(1f).fillMaxWidth()
                )
            }
        }

        AgentPromptBar(
            value = goalInput,
            onValueChange = { goalInput = it },
            placeholder = "Describe a multi-step workflow to build & execute...",
            accent = accent,
            isBusy = isRunning,
            onSend = {
                val goal = goalInput
                goalInput = ""
                if (!isLandscape) selectedTab = 1
                viewModel.generateSetuWorkflow(goal)
            }
        )
    }

    if (showAddStepDialog) {
        var stepLabel by remember { mutableStateOf("AI Reasoning") }
        var stepPrompt by remember { mutableStateOf("Summarize collected context and list key actions.") }
        var stepType by remember { mutableStateOf("agent") }
        AlertDialog(
            onDismissRequest = { showAddStepDialog = false },
            containerColor = colors.surface,
            title = { Text("Add Pipeline Node", color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("agent" to "AI Agent", "search" to "Web Search", "action" to "Notify").forEach { (id, lbl) ->
                            FilterChip(
                                selected = stepType == id,
                                onClick = { stepType = id },
                                label = { Text(lbl, fontSize = 11.sp) }
                            )
                        }
                    }
                    OutlinedTextField(
                        value = stepLabel,
                        onValueChange = { stepLabel = it },
                        label = { Text("Node Title") },
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = stepPrompt,
                        onValueChange = { stepPrompt = it },
                        label = { Text("Prompt / Query") },
                        minLines = 2
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.addSetuStep(
                            type = stepType,
                            label = stepLabel.ifBlank { "Custom Node" },
                            subtitle = stepPrompt.take(48),
                            prompt = stepPrompt
                        )
                        showAddStepDialog = false
                    }
                ) { Text("Add", color = accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showAddStepDialog = false }) {
                    Text("Cancel", color = colors.inkMuted)
                }
            }
        )
    }
}

@Composable
private fun SetuPipelineCanvas(
    nodes: List<com.neuralai.agent.ui.SetuNode>,
    isRunning: Boolean,
    onRemove: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    LazyColumn(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(0.dp)
    ) {
        itemsIndexed(nodes, key = { _, n -> n.id }) { idx, node ->
            val nodeTint = when (node.type) {
                "trigger" -> Color(0xFFD97706)
                "search" -> Color(0xFF2563EB)
                "agent" -> Color(0xFF0F9D74)
                else -> Color(0xFF5B46E8)
            }
            val nodeIcon = when (node.type) {
                "trigger" -> Icons.Default.Schedule
                "search" -> Icons.Default.Public
                "agent" -> Icons.Default.AutoAwesome
                else -> Icons.Default.Notifications
            }

            Surface(
                shape = RoundedCornerShape(16.dp),
                color = colors.surface,
                border = BorderStroke(
                    width = if (node.status == "running") 1.5.dp else 1.dp,
                    color = if (node.status == "running") nodeTint else colors.border
                ),
                shadowElevation = if (colors.isDark) 0.dp else 2.dp,
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(11.dp))
                            .background(nodeTint.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(nodeIcon, null, tint = nodeTint, modifier = Modifier.size(18.dp))
                    }

                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Box(
                                modifier = Modifier
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(nodeTint),
                                contentAlignment = Alignment.Center
                            ) {
                                Text("${idx + 1}", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                            }
                            Text(node.label, color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            Surface(shape = RoundedCornerShape(5.dp), color = nodeTint.copy(alpha = 0.12f)) {
                                Text(
                                    node.type.uppercase(),
                                    color = nodeTint,
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp)
                                )
                            }
                        }
                        Text(node.subtitle, color = colors.inkMuted, fontSize = 11.sp)
                    }

                    when (node.status) {
                        "running" -> CircularProgressIndicator(strokeWidth = 2.dp, color = nodeTint, modifier = Modifier.size(17.dp))
                        "done" -> Icon(Icons.Default.CheckCircle, null, tint = colors.success, modifier = Modifier.size(19.dp))
                        "error" -> Icon(Icons.Default.Error, null, tint = colors.danger, modifier = Modifier.size(19.dp))
                        else -> if (!isRunning && nodes.size > 1) {
                            Icon(
                                Icons.Default.DeleteOutline,
                                contentDescription = "Remove Node",
                                tint = colors.inkMuted,
                                modifier = Modifier.size(18.dp).clickable { onRemove(node.id) }
                            )
                        }
                    }
                }
            }

            // Flow connector line between nodes
            if (idx < nodes.lastIndex) {
                Box(
                    modifier = Modifier.fillMaxWidth().height(18.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Box(modifier = Modifier.width(2.dp).fillMaxHeight().background(colors.border))
                }
            }
        }
    }
}

@Composable
private fun SetuLogsPane(
    logs: List<com.neuralai.agent.ui.SetuLogEntry>,
    accent: Color,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceAlt,
        border = BorderStroke(1.dp, colors.border),
        modifier = modifier
    ) {
        LazyColumn(
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            item {
                Text("PIPELINE EXECUTION TRACE", color = accent, fontSize = 10.sp, fontWeight = FontWeight.Bold)
            }
            items(logs.reversed(), key = { it.id }) { entry ->
                val levelColor = when (entry.level) {
                    "success" -> colors.success
                    "warn" -> colors.danger
                    else -> colors.inkSecondary
                }
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = colors.surface,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "[${entry.time}] ${entry.message}",
                        color = levelColor,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        lineHeight = 16.sp,
                        modifier = Modifier.padding(10.dp)
                    )
                }
            }
        }
    }
}
