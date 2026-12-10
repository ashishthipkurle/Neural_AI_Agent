package com.neuralai.agent.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

// Legacy aliases retained so non-UI modules compile unchanged
val NeuralBlack = Color(0xFF0C0B14)
val NeuralDark = Color(0xFF161722)
val CyanGlow = Color(0xFF5B46E8)
val CyanDim = Color(0xFFEDE9FE)
val SlateText = Color(0xFF4B495D)
val PurpleAccent = Color(0xFF7C5CFF)
val AmberWarn = Color(0xFFD97706)
val EmeraldSuccess = Color(0xFF0F9D74)

// Sutra Desktop Light Palette (default)
val SutraLightBg = Color(0xFFF5F6FB)
val SutraLightSurface = Color(0xFFFFFFFF)
val SutraLightSurfaceAlt = Color(0xFFEEF0F7)
val SutraLightBorder = Color(0xFFE0E2EE)
val SutraLightInk = Color(0xFF16151F)
val SutraLightInkSecondary = Color(0xFF4B495D)
val SutraLightInkMuted = Color(0xFF6D6B80)
val SutraLightBrand = Color(0xFF5B46E8)
val SutraLightBrandDeep = Color(0xFF5838D6)
val SutraLightBrandSoft = Color(0xFFEDE9FE)
val SutraLightCodeBg = Color(0xFFF8F9FD)

// Sutra Desktop Dark Palette (toggleable)
val SutraDarkBg = Color(0xFF0C0B14)
val SutraDarkSurface = Color(0xFF161722)
val SutraDarkSurfaceAlt = Color(0xFF1E2030)
val SutraDarkBorder = Color(0xFF2B2D42)
val SutraDarkInk = Color(0xFFF3F2F8)
val SutraDarkInkSecondary = Color(0xFFB4B2C7)
val SutraDarkInkMuted = Color(0xFF9A97B0)
val SutraDarkBrand = Color(0xFF7C5CFF)
val SutraDarkBrandDeep = Color(0xFF5B46E8)
val SutraDarkBrandSoft = Color(0x297C5CFF)
val SutraDarkCodeBg = Color(0xFF12131D)

// Semantic Accents
val SutraEmeraldLight = Color(0xFF0F9D74)
val SutraEmeraldDark = Color(0xFF10B981)
val SutraAmberLight = Color(0xFFD97706)
val SutraAmberDark = Color(0xFFF59E0B)
val SutraRoseLight = Color(0xFFE5484D)
val SutraRoseDark = Color(0xFFF43F5E)
val SutraInfoLight = Color(0xFF2563EB)
val SutraInfoDark = Color(0xFF60A5FA)

@Immutable
data class SutraPalette(
    val isDark: Boolean,
    val background: Color,
    val surface: Color,
    val surfaceAlt: Color,
    val border: Color,
    val ink: Color,
    val inkSecondary: Color,
    val inkMuted: Color,
    val brand: Color,
    val brandDeep: Color,
    val brandSoft: Color,
    val success: Color,
    val warning: Color,
    val danger: Color,
    val info: Color,
    val codeSurface: Color
)

val LightSutraPalette = SutraPalette(
    isDark = false,
    background = SutraLightBg,
    surface = SutraLightSurface,
    surfaceAlt = SutraLightSurfaceAlt,
    border = SutraLightBorder,
    ink = SutraLightInk,
    inkSecondary = SutraLightInkSecondary,
    inkMuted = SutraLightInkMuted,
    brand = SutraLightBrand,
    brandDeep = SutraLightBrandDeep,
    brandSoft = SutraLightBrandSoft,
    success = SutraEmeraldLight,
    warning = SutraAmberLight,
    danger = SutraRoseLight,
    info = SutraInfoLight,
    codeSurface = SutraLightCodeBg
)

val DarkSutraPalette = SutraPalette(
    isDark = true,
    background = SutraDarkBg,
    surface = SutraDarkSurface,
    surfaceAlt = SutraDarkSurfaceAlt,
    border = SutraDarkBorder,
    ink = SutraDarkInk,
    inkSecondary = SutraDarkInkSecondary,
    inkMuted = SutraDarkInkMuted,
    brand = SutraDarkBrand,
    brandDeep = SutraDarkBrandDeep,
    brandSoft = SutraDarkBrandSoft,
    success = SutraEmeraldDark,
    warning = SutraAmberDark,
    danger = SutraRoseDark,
    info = SutraInfoDark,
    codeSurface = SutraDarkCodeBg
)

val LocalSutraColors = staticCompositionLocalOf { LightSutraPalette }
