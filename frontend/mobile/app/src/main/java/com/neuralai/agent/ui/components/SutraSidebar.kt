package com.neuralai.agent.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.neuralai.agent.data.entities.ChatMessage
import com.neuralai.agent.ui.ChatSessionSummary
import com.neuralai.agent.ui.theme.SutraTheme

data class SutraNavEntry(
    val id: String,
    val label: String,
    val icon: ImageVector,
    val accent: Color,
    val badge: String? = null
)

val desktopAgentEntries = listOf(
    SutraNavEntry("Kubera", "Kubera", Icons.Default.CandlestickChart, Color(0xFF0F766E)),
    SutraNavEntry("Vajra", "Vajra", Icons.Default.Security, Color(0xFFC62828)),
    SutraNavEntry("Shilpi", "Shilpi", Icons.Default.Code, Color(0xFF5B46E8)),
    SutraNavEntry("Indra", "Indra", Icons.Default.AutoAwesome, Color(0xFF0F9D74), badge = "HOME"),
    SutraNavEntry("Vayu", "Vayu", Icons.Default.Bolt, Color(0xFFB45309)),
    SutraNavEntry("Setu", "Setu", Icons.Default.Hub, Color(0xFFA16207)),
    SutraNavEntry("Vani", "Vani", Icons.Default.Mic, Color(0xFFBE185D))
)

val desktopFeatureEntries = listOf(
    SutraNavEntry("camera", "Live Camera", Icons.Default.CameraAlt, Color(0xFF1D4ED8)),
    SutraNavEntry("cctv", "Surveillance CCTV", Icons.Default.Videocam, Color(0xFFC62828)),
    SutraNavEntry("system", "System Analysis", Icons.Default.MonitorHeart, Color(0xFF0F9D74)),
    SutraNavEntry("dashboard", "Dashboard", Icons.Default.Dashboard, Color(0xFF4A4660)),
    SutraNavEntry("history", "Chat History", Icons.Default.History, Color(0xFF5B46E8)),
    SutraNavEntry("settings", "LLM & API Settings", Icons.Default.Settings, Color(0xFF4A4660))
)

/**
 * Shared Desktop-Sutra sidebar content used both inside:
 * - Portrait hamburger slide-over drawer
 * - Landscape persistent left sidebar
 */
@Composable
fun SutraSidebarContent(
    activeAgent: String,
    activeFeature: String?,
    isDarkTheme: Boolean,
    chatSessions: List<ChatSessionSummary>,
    activeSessionId: String,
    onNewChat: () -> Unit,
    onSelectSession: (String) -> Unit,
    onDeleteSession: (String) -> Unit,
    onSelectAgent: (String) -> Unit,
    onSelectFeature: (String) -> Unit,
    onToggleDarkTheme: () -> Unit,
    onCloseDrawer: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    var searchQuery by remember { mutableStateOf("") }

    Column(
        modifier = modifier
            .fillMaxHeight()
            .background(if (colors.isDark) colors.background else Color(0xFFECEEF7))
            .padding(horizontal = 12.dp, vertical = 12.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // + New Chat button + optional close/collapse button
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(14.dp))
                    .background(
                        Brush.horizontalGradient(
                            listOf(colors.brand, Color(0xFF7C5CFF))
                        )
                    )
                    .clickable {
                        onNewChat()
                        onCloseDrawer?.invoke()
                    }
                    .padding(vertical = 10.dp),
                contentAlignment = Alignment.Center
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(Icons.Default.Add, null, tint = Color.White, modifier = Modifier.size(16.dp))
                    Text(
                        "New Chat",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }

            if (onCloseDrawer != null) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.surface,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier
                        .size(38.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .clickable { onCloseDrawer() }
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            Icons.Default.Close,
                            contentDescription = "Close Menu",
                            tint = colors.inkMuted,
                            modifier = Modifier.size(17.dp)
                        )
                    }
                }
            }
        }

        // Search chats bar
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(Icons.Default.Search, null, tint = colors.inkMuted, modifier = Modifier.size(15.dp))
                Box(modifier = Modifier.weight(1f)) {
                    if (searchQuery.isEmpty()) {
                        Text("Search chats", color = colors.inkMuted, fontSize = 12.sp)
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = TextStyle(color = colors.ink, fontSize = 12.sp),
                        cursorBrush = SolidColor(colors.brand),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        }

        // AGENTS Section
        Text(
            "AGENTS",
            color = colors.inkMuted,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.9.sp,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            desktopAgentEntries.forEach { item ->
                val isSelected = activeFeature == null && activeAgent.equals(item.id, ignoreCase = true)
                SidebarRow(
                    label = item.label,
                    icon = item.icon,
                    accent = item.accent,
                    badge = item.badge,
                    selected = isSelected,
                    onClick = {
                        onSelectAgent(item.id)
                        onCloseDrawer?.invoke()
                    }
                )
            }
        }

        // FEATURES Section
        Text(
            "FEATURES",
            color = colors.inkMuted,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.9.sp,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            desktopFeatureEntries.forEach { item ->
                val isSelected = activeFeature.equals(item.id, ignoreCase = true)
                SidebarRow(
                    label = item.label,
                    icon = item.icon,
                    accent = item.accent,
                    selected = isSelected,
                    onClick = {
                        onSelectFeature(item.id)
                        onCloseDrawer?.invoke()
                    }
                )
            }
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        // INDRA Saved Chat Threads
        val filteredSessions = remember(chatSessions, searchQuery) {
            if (searchQuery.isBlank()) chatSessions
            else chatSessions.filter { it.title.contains(searchQuery, ignoreCase = true) }
        }
        if (filteredSessions.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    "INDRA",
                    color = colors.inkMuted,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.9.sp
                )
                Text(
                    "${filteredSessions.size}",
                    color = colors.inkMuted,
                    fontSize = 10.sp
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                filteredSessions.take(12).forEach { session ->
                    val isCurrentSession = session.sessionId == activeSessionId && activeAgent.equals("Indra", ignoreCase = true)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (isCurrentSession) colors.brandSoft else Color.Transparent)
                            .clickable {
                                onSelectSession(session.sessionId)
                                onSelectAgent("Indra")
                                onCloseDrawer?.invoke()
                            }
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp)
                    ) {
                        Icon(
                            Icons.Default.ChatBubbleOutline,
                            null,
                            tint = if (isCurrentSession) colors.brand else colors.inkMuted,
                            modifier = Modifier.size(13.dp)
                        )
                        Text(
                            text = session.title,
                            color = if (isCurrentSession) colors.brand else colors.inkSecondary,
                            fontSize = 12.sp,
                            fontWeight = if (isCurrentSession) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Icon(
                            Icons.Default.Close,
                            contentDescription = "Delete chat",
                            tint = colors.inkMuted.copy(alpha = 0.7f),
                            modifier = Modifier
                                .size(13.dp)
                                .clickable { onDeleteSession(session.sessionId) }
                        )
                    }
                }
            }
        }

        // Theme Switcher inside Sidebar
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = colors.surface,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleDarkTheme() }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        if (isDarkTheme) Icons.Default.DarkMode else Icons.Default.LightMode,
                        null,
                        tint = colors.brand,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(
                        if (isDarkTheme) "Dark Mode" else "Light Mode",
                        color = colors.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
                Switch(
                    checked = isDarkTheme,
                    onCheckedChange = { onToggleDarkTheme() },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = colors.brand,
                        uncheckedThumbColor = colors.inkMuted,
                        uncheckedTrackColor = colors.surfaceAlt
                    )
                )
            }
        }
    }
}

@Composable
private fun SidebarRow(
    label: String,
    icon: ImageVector,
    accent: Color,
    selected: Boolean,
    badge: String? = null,
    onClick: () -> Unit
) {
    val colors = SutraTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(11.dp))
            .background(if (selected) colors.brandSoft else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = if (selected) colors.brand else accent,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = label,
            color = if (selected) colors.brand else colors.ink,
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        if (badge != null) {
            Surface(
                shape = RoundedCornerShape(6.dp),
                color = colors.surface,
                border = BorderStroke(1.dp, colors.border)
            ) {
                Text(
                    text = badge,
                    color = colors.inkMuted,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                )
            }
        }
    }
}
