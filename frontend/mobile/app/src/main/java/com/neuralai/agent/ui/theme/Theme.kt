package com.neuralai.agent.ui.theme

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

private val LightColorScheme = lightColorScheme(
    primary = SutraLightBrand,
    onPrimary = Color.White,
    secondary = SutraLightBrandDeep,
    onSecondary = Color.White,
    tertiary = SutraEmeraldLight,
    background = SutraLightBg,
    onBackground = SutraLightInk,
    surface = SutraLightSurface,
    onSurface = SutraLightInk,
    surfaceVariant = SutraLightSurfaceAlt,
    onSurfaceVariant = SutraLightInkMuted,
    outline = SutraLightBorder,
    error = SutraRoseLight
)

private val DarkColorScheme = darkColorScheme(
    primary = SutraDarkBrand,
    onPrimary = Color.White,
    secondary = SutraDarkBrandDeep,
    onSecondary = Color.White,
    tertiary = SutraEmeraldDark,
    background = SutraDarkBg,
    onBackground = SutraDarkInk,
    surface = SutraDarkSurface,
    onSurface = SutraDarkInk,
    surfaceVariant = SutraDarkSurfaceAlt,
    onSurfaceVariant = SutraDarkInkMuted,
    outline = SutraDarkBorder,
    error = SutraRoseDark
)

@Composable
fun NeuralAgentTheme(
    darkTheme: Boolean = false,
    content: @Composable () -> Unit
) {
    val palette = if (darkTheme) DarkSutraPalette else LightSutraPalette
    val colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as Activity).window
            window.statusBarColor = palette.background.toArgb()
            window.navigationBarColor = palette.surface.toArgb()

            val windowInsetsController = WindowCompat.getInsetsController(window, view)
            windowInsetsController.isAppearanceLightStatusBars = !darkTheme
            windowInsetsController.isAppearanceLightNavigationBars = !darkTheme
        }
    }

    CompositionLocalProvider(LocalSutraColors provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = Typography,
            content = content
        )
    }
}

object SutraTheme {
    val colors: SutraPalette
        @Composable
        get() = LocalSutraColors.current
}
