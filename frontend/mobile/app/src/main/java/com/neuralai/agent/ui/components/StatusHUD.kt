package com.neuralai.agent.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.neuralai.agent.R
import com.neuralai.agent.core.AIState
import com.neuralai.agent.ui.theme.SutraTheme

@Composable
fun StatusHUD(
    aiState: AIState,
    systemStatus: String,
    modifier: Modifier = Modifier,
    activeAgent: String = "Indra",
    isDarkTheme: Boolean = false,
    isLandscape: Boolean = false,
    isWakeListening: Boolean = false,
    onMenuClick: (() -> Unit)? = null,
    onToggleTheme: (() -> Unit)? = null,
    onSettingsClick: (() -> Unit)? = null
) {
    val colors = SutraTheme.colors
    val effectiveState = if (aiState == AIState.IDLE && isWakeListening) AIState.LISTENING else aiState
    val statusColor = when (effectiveState) {
        AIState.IDLE -> colors.success
        AIState.THINKING -> colors.brand
        AIState.LISTENING -> colors.info
        AIState.SPEAKING -> colors.brand
        AIState.EXECUTING -> colors.warning
        AIState.ERROR -> colors.danger
    }

    val statusLabel = when (effectiveState) {
        AIState.IDLE -> "Idle"
        AIState.THINKING -> "Thinking"
        AIState.LISTENING -> "Listening"
        AIState.SPEAKING -> "Responding"
        AIState.EXECUTING -> "Working"
        AIState.ERROR -> "Error"
    }

    if (isLandscape) {
        // Desktop Sutra TopBar replica (logo left + active agent pill + status pill | theme + settings right)
        Column(
            modifier = modifier
                .fillMaxWidth()
                .background(if (colors.isDark) colors.background else Color(0xFFECEEF7))
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (onMenuClick != null) {
                        HeaderSquareBtn(
                            onClick = onMenuClick
                        ) {
                            Icon(
                                Icons.Default.Menu,
                                contentDescription = "Toggle Sidebar",
                                tint = colors.ink,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                    SutraBrandLogo()
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.brandSoft
                    ) {
                        Text(
                            text = activeAgent,
                            color = colors.brand,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    StatusPillBadge(statusLabel = statusLabel, statusColor = statusColor)
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (onToggleTheme != null) {
                        HeaderSquareBtn(onClick = onToggleTheme) {
                            Icon(
                                if (isDarkTheme) Icons.Default.LightMode else Icons.Default.DarkMode,
                                contentDescription = "Toggle Theme",
                                tint = colors.inkSecondary,
                                modifier = Modifier.size(15.dp)
                            )
                        }
                    }
                    if (onSettingsClick != null) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.surface,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { onSettingsClick() }
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp)
                            ) {
                                Icon(
                                    Icons.Default.Settings,
                                    contentDescription = "Settings",
                                    tint = colors.inkSecondary,
                                    modifier = Modifier.size(14.dp)
                                )
                                Text(
                                    "Settings",
                                    color = colors.ink,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                }
            }
        }
    } else {
        // Portrait Header: Burger Menu (Top-Left) | Sutra Logo (Centered) | Status Dot (Right)
        Column(modifier = modifier.fillMaxWidth().background(colors.surface)) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 12.dp)
            ) {
                // Top-Left Burger Button
                if (onMenuClick != null) {
                    HeaderSquareBtn(
                        onClick = onMenuClick,
                        modifier = Modifier.align(Alignment.CenterStart)
                    ) {
                        Icon(
                            Icons.Default.Menu,
                            contentDescription = "Open Menu",
                            tint = colors.ink,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }

                // Exact Centered Sutra Logo
                Row(
                    modifier = Modifier.align(Alignment.Center),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    SutraBrandLogo()
                }

                // Top-Right Compact Status Pill
                Box(modifier = Modifier.align(Alignment.CenterEnd)) {
                    StatusPillBadge(statusLabel = statusLabel, statusColor = statusColor)
                }
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
        }
    }
}

@Composable
fun SutraBrandLogo() {
    val colors = SutraTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Image(
            painter = painterResource(id = R.drawable.ic_sutra_logo),
            contentDescription = "Sutra Logo",
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(26.dp)
        )
        Text(
            text = "Sutra",
            color = colors.ink,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.2).sp
        )
    }
}

@Composable
private fun StatusPillBadge(statusLabel: String, statusColor: Color) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = colors.surfaceAlt,
        border = BorderStroke(1.dp, colors.border)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(statusColor)
            )
            Text(
                text = statusLabel,
                color = colors.inkSecondary,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }
}

@Composable
private fun HeaderSquareBtn(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val colors = SutraTheme.colors
    Surface(
        shape = RoundedCornerShape(11.dp),
        color = colors.surfaceAlt,
        border = BorderStroke(1.dp, colors.border),
        modifier = modifier
            .size(36.dp)
            .clip(RoundedCornerShape(11.dp))
            .clickable(onClick = onClick)
    ) {
        Box(contentAlignment = Alignment.Center) {
            content()
        }
    }
}
