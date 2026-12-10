package com.neuralai.agent.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import com.neuralai.agent.ui.theme.SutraTheme

/**
 * Clean Sutra Desktop ambient backdrop with soft lavender / violet / mint radial glow.
 */
@Composable
fun GeometricBackground(modifier: Modifier = Modifier) {
    val colors = SutraTheme.colors
    val baseColor = colors.background
    val violetHalo = if (colors.isDark) Color(0x227C5CFF) else Color(0x145B46E8)
    val tealHalo = if (colors.isDark) Color(0x1810B981) else Color(0x100F9D74)

    Canvas(modifier = modifier.fillMaxSize()) {
        drawRect(color = baseColor)

        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(violetHalo, Color.Transparent),
                center = Offset(size.width * 0.25f, size.height * 0.18f),
                radius = size.maxDimension * 0.45f
            ),
            radius = size.maxDimension * 0.45f,
            center = Offset(size.width * 0.25f, size.height * 0.18f)
        )

        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(tealHalo, Color.Transparent),
                center = Offset(size.width * 0.72f, size.height * 0.34f),
                radius = size.maxDimension * 0.42f
            ),
            radius = size.maxDimension * 0.42f,
            center = Offset(size.width * 0.72f, size.height * 0.34f)
        )
    }
}
