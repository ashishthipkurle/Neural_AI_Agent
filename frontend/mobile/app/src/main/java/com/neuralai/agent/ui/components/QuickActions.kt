package com.neuralai.agent.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.CandlestickChart
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.neuralai.agent.ui.theme.SutraTheme

data class SutraAgentChip(
    val id: String,
    val name: String,
    val role: String,
    val icon: ImageVector,
    val accent: Color
)

val sutraAgentRoster = listOf(
    SutraAgentChip("indra", "Indra", "Assistant", Icons.Default.AutoAwesome, Color(0xFF0F9D74)),
    SutraAgentChip("shilpi", "Shilpi", "Code IDE", Icons.Default.Code, Color(0xFF5B46E8)),
    SutraAgentChip("kubera", "Kubera", "Trading", Icons.Default.CandlestickChart, Color(0xFF10B981)),
    SutraAgentChip("vajra", "Vajra", "Security", Icons.Default.Security, Color(0xFFF59E0B)),
    SutraAgentChip("vayu", "Vayu", "Control", Icons.Default.Bolt, Color(0xFF2563EB)),
    SutraAgentChip("vani", "Vani", "Voice", Icons.Default.Mic, Color(0xFFE5484D))
)

@Composable
fun QuickActions(
    onDashboardClick: () -> Unit,
    onCameraClick: () -> Unit,
    onSettingsClick: () -> Unit,
    modifier: Modifier = Modifier,
    activeAgent: String = "Indra",
    onSelectAgent: ((String) -> Unit)? = null
) {
    val colors = SutraTheme.colors

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (onSelectAgent != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                sutraAgentRoster.forEach { agent ->
                    val selected = activeAgent.equals(agent.name, ignoreCase = true)
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = if (selected) colors.brandSoft else colors.surface,
                        border = BorderStroke(
                            1.dp,
                            if (selected) colors.brand.copy(alpha = 0.45f) else colors.border
                        ),
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { onSelectAgent(agent.name) }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(7.dp)
                                    .background(
                                        if (selected) colors.brand else agent.accent,
                                        RoundedCornerShape(4.dp)
                                    )
                            )
                            Text(
                                text = agent.name,
                                color = if (selected) colors.brand else colors.ink,
                                fontSize = 12.sp,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                            )
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            ActionPill(
                icon = Icons.Default.Dashboard,
                label = "System",
                onClick = onDashboardClick,
                modifier = Modifier.weight(1f)
            )
            ActionPill(
                icon = Icons.Default.CameraAlt,
                label = "Camera",
                onClick = onCameraClick,
                modifier = Modifier.weight(1f)
            )
            ActionPill(
                icon = Icons.Default.Settings,
                label = "Settings",
                onClick = onSettingsClick,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun ActionPill(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = SutraTheme.colors
    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = colors.surface,
        border = BorderStroke(1.dp, colors.border)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = label,
                tint = colors.brand,
                modifier = Modifier.size(16.dp)
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
                text = label,
                color = colors.ink,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }
}
