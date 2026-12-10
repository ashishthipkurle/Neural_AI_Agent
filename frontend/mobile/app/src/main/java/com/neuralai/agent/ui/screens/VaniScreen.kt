package com.neuralai.agent.ui.screens

import android.content.res.Configuration
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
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

private val vaniPlatforms = listOf("Instagram", "LinkedIn", "YouTube Script", "X Thread", "Docs", "Email")
private val vaniTones = listOf("Professional", "Casual", "Bold", "Storytelling")
private val vaniLengths = listOf("Short", "Medium", "Detailed")
private val vaniStyles = listOf("Engaging", "Minimal", "Technical")

@Composable
fun VaniScreen(
    viewModel: AgentWorkspaceViewModel = hiltViewModel()
) {
    val colors = SutraTheme.colors
    val accent = Color(0xFFBE185D)
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val platform by viewModel.vaniPlatform.collectAsState()
    val tone by viewModel.vaniTone.collectAsState()
    val length by viewModel.vaniLength.collectAsState()
    val style by viewModel.vaniStyle.collectAsState()
    val drafts by viewModel.vaniDrafts.collectAsState()
    val activeIdx by viewModel.vaniActiveIndex.collectAsState()
    val isGenerating by viewModel.isVaniGenerating.collectAsState()

    var topicInput by remember { mutableStateOf("") }
    val activeDraft = drafts.getOrNull(activeIdx)
    val wordCount = remember(activeDraft?.content) {
        activeDraft?.content?.trim()?.split(Regex("\\s+"))?.count { it.isNotBlank() } ?: 0
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        SutraHeroBanner(
            title = "Vani",
            subtitle = "Editorial Content, Script & Copy Studio",
            accent = accent,
            icon = Icons.Default.AutoFixHigh,
            badgeLabel = "STUDIO",
            isBusy = isGenerating,
            bottomStats = {
                SutraTelemetryPill("FORMAT", platform, accent, Modifier.weight(1f))
                SutraTelemetryPill("DRAFTS", "${drafts.size}", colors.brand, Modifier.widthIn(min = 70.dp))
                SutraTelemetryPill("WORDS", "$wordCount", colors.success, Modifier.widthIn(min = 70.dp))
            }
        )

        if (isLandscape) {
            Row(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                VaniControlsCard(
                    platform = platform,
                    tone = tone,
                    length = length,
                    style = style,
                    accent = accent,
                    onPlatform = { viewModel.setVaniPlatform(it) },
                    onTone = { viewModel.setVaniTone(it) },
                    onLength = { viewModel.setVaniLength(it) },
                    onStyle = { viewModel.setVaniStyle(it) },
                    modifier = Modifier.weight(0.85f).fillMaxHeight()
                )
                Column(modifier = Modifier.weight(1.4f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    VaniStageCard(
                        platform = platform,
                        tone = tone,
                        drafts = drafts,
                        activeIdx = activeIdx,
                        activeDraft = activeDraft,
                        isGenerating = isGenerating,
                        accent = accent,
                        onSelectVersion = { viewModel.setVaniActiveIndex(it) },
                        onCopy = {
                            clipboard.setText(AnnotatedString(it))
                            Toast.makeText(context, "Copied draft", Toast.LENGTH_SHORT).show()
                        },
                        onShare = { viewModel.shareVaniText(it) },
                        modifier = Modifier.weight(1f).fillMaxWidth()
                    )
                    AgentPromptBar(
                        value = topicInput,
                        onValueChange = { topicInput = it },
                        placeholder = "Enter topic or creative brief for $platform...",
                        accent = accent,
                        isBusy = isGenerating,
                        onSend = {
                            val t = topicInput
                            topicInput = ""
                            viewModel.generateVaniContent(t)
                        }
                    )
                }
            }
        } else {
            // Compact Platform Pills + Clean 3 Dropdown Selectors
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                vaniPlatforms.forEach { p ->
                    val selected = p == platform
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (selected) accent else colors.surface,
                        border = BorderStroke(1.dp, if (selected) accent else colors.border),
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .clickable { viewModel.setVaniPlatform(p) }
                    ) {
                        Text(
                            text = p,
                            color = if (selected) Color.White else colors.ink,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                VaniDropdownPill("Tone", tone, vaniTones, accent, { viewModel.setVaniTone(it) }, Modifier.weight(1f))
                VaniDropdownPill("Length", length, vaniLengths, Color(0xFF5B46E8), { viewModel.setVaniLength(it) }, Modifier.weight(1f))
                VaniDropdownPill("Style", style, vaniStyles, Color(0xFF0F9D74), { viewModel.setVaniStyle(it) }, Modifier.weight(1f))
            }

            VaniStageCard(
                platform = platform,
                tone = tone,
                drafts = drafts,
                activeIdx = activeIdx,
                activeDraft = activeDraft,
                isGenerating = isGenerating,
                accent = accent,
                onSelectVersion = { viewModel.setVaniActiveIndex(it) },
                onCopy = {
                    clipboard.setText(AnnotatedString(it))
                    Toast.makeText(context, "Copied draft", Toast.LENGTH_SHORT).show()
                },
                onShare = { viewModel.shareVaniText(it) },
                modifier = Modifier.weight(1f).fillMaxWidth()
            )

            AgentPromptBar(
                value = topicInput,
                onValueChange = { topicInput = it },
                placeholder = "Topic for $platform ($tone · $length)...",
                accent = accent,
                isBusy = isGenerating,
                onSend = {
                    val t = topicInput
                    topicInput = ""
                    viewModel.generateVaniContent(t)
                }
            )
        }
    }
}

@Composable
private fun VaniControlsCard(
    platform: String,
    tone: String,
    length: String,
    style: String,
    accent: Color,
    onPlatform: (String) -> Unit,
    onTone: (String) -> Unit,
    onLength: (String) -> Unit,
    onStyle: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text("TARGET PLATFORM", color = accent, fontSize = 10.sp, fontWeight = FontWeight.Bold)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                vaniPlatforms.forEach { p ->
                    FilterChip(selected = platform == p, onClick = { onPlatform(p) }, label = { Text(p, fontSize = 11.sp) })
                }
            }
            VaniDropdownPill("Tone", tone, vaniTones, accent, onTone, Modifier.fillMaxWidth())
            VaniDropdownPill("Length", length, vaniLengths, Color(0xFF5B46E8), onLength, Modifier.fillMaxWidth())
            VaniDropdownPill("Style", style, vaniStyles, Color(0xFF0F9D74), onStyle, Modifier.fillMaxWidth())
        }
    }
}

@Composable
private fun VaniDropdownPill(
    label: String,
    value: String,
    options: List<String>,
    accent: Color,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    var expanded by remember { mutableStateOf(false) }

    Box(modifier = modifier) {
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .clickable { expanded = true }
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(label, color = colors.inkMuted, fontSize = 9.sp)
                    Text(value, color = accent, fontSize = 11.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                }
                Icon(Icons.Default.ArrowDropDown, null, tint = colors.inkMuted, modifier = Modifier.size(16.dp))
            }
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { opt ->
                DropdownMenuItem(
                    text = { Text(opt, fontSize = 13.sp, fontWeight = if (opt == value) FontWeight.Bold else FontWeight.Normal) },
                    onClick = {
                        onSelect(opt)
                        expanded = false
                    }
                )
            }
        }
    }
}

@Composable
private fun VaniStageCard(
    platform: String,
    tone: String,
    drafts: List<com.neuralai.agent.ui.VaniDraft>,
    activeIdx: Int,
    activeDraft: com.neuralai.agent.ui.VaniDraft?,
    isGenerating: Boolean,
    accent: Color,
    onSelectVersion: (Int) -> Unit,
    onCopy: (String) -> Unit,
    onShare: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border),
        shadowElevation = if (colors.isDark) 0.dp else 2.dp,
        modifier = modifier
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (drafts.isEmpty()) {
                        Text("EDITORIAL STAGE", color = accent, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    } else {
                        drafts.forEachIndexed { idx, _ ->
                            val selected = idx == activeIdx
                            Surface(
                                shape = RoundedCornerShape(8.dp),
                                color = if (selected) accent else colors.surfaceAlt,
                                border = BorderStroke(1.dp, if (selected) accent else colors.border),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { onSelectVersion(idx) }
                            ) {
                                Text(
                                    text = "v${idx + 1}",
                                    color = if (selected) Color.White else colors.inkSecondary,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                                )
                            }
                        }
                    }
                }

                if (activeDraft != null) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Surface(
                            shape = RoundedCornerShape(9.dp),
                            color = colors.surfaceAlt,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.clip(RoundedCornerShape(9.dp)).clickable { onCopy(activeDraft.content) }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Icon(Icons.Default.ContentCopy, null, tint = colors.ink, modifier = Modifier.size(13.dp))
                                Text("Copy", color = colors.ink, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                        Surface(
                            shape = RoundedCornerShape(9.dp),
                            color = accent.copy(alpha = 0.14f),
                            modifier = Modifier.clip(RoundedCornerShape(9.dp)).clickable { onShare(activeDraft.content) }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Icon(Icons.Default.Share, null, tint = accent, modifier = Modifier.size(13.dp))
                                Text("Share", color = accent, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }

            HorizontalDivider(color = colors.border, thickness = 1.dp)

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
            ) {
                if (isGenerating) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(top = 42.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        CircularProgressIndicator(color = accent, strokeWidth = 2.5.dp, modifier = Modifier.size(30.dp))
                        Text("Composing $platform ($tone)...", color = colors.inkMuted, fontSize = 12.sp)
                    }
                } else if (activeDraft == null) {
                    Column(
                        modifier = Modifier.padding(top = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            "Create publish-ready content for $platform",
                            color = colors.ink,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            "Select platform, tone, length, and style, then enter a topic below — Vani will craft formatted copy ready to copy or share directly.",
                            color = colors.inkMuted,
                            fontSize = 12.sp,
                            lineHeight = 19.sp
                        )
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = "${activeDraft.platform} · ${activeDraft.tone} · ${activeDraft.length} · ${activeDraft.style}",
                            color = accent,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = activeDraft.content,
                            color = colors.ink,
                            fontSize = 13.sp,
                            lineHeight = 20.sp
                        )
                    }
                }
            }
        }
    }
}
