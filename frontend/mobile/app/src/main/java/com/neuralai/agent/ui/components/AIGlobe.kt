package com.neuralai.agent.ui.components

import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import com.neuralai.agent.core.AIState
import com.neuralai.agent.ui.theme.SutraTheme
import kotlinx.coroutines.isActive
import kotlin.math.*
import kotlin.random.Random

private const val N_TOTAL = 2400
private const val N_LATTICE = 1500
private const val N_BARS = 37
private const val HALF_BARS = (N_BARS - 1) / 2f

private val VIOLET_TARGET = floatArrayOf(104f, 68f, 214f)

private class GlobeParticle(
    val x: Float,
    val y: Float,
    val z: Float,
    val a: Float,
    val k: Int,
    val s: Float,
    val ex: Boolean,
    val sx: Float,
    val sy: Float,
    val sz: Float,
    val dl: Float,
    val bi: Int,
    val bt: Float,
    val gs: Float,
    var cx: Float = 0f,
    var cy: Float = 0f,
    var cz: Float = 0f,
    var init: Boolean = false
)

private fun mixRgb(a: FloatArray, b: FloatArray, t: Float): FloatArray {
    return floatArrayOf(
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t
    )
}

fun agentAccentRgb(@Suppress("UNUSED_PARAMETER") agentName: String): FloatArray =
    floatArrayOf(45f, 212f, 191f) // Keep consistent Sutra Teal -> Violet palette across agent changes

/**
 * 1:1 Compose Canvas port of Desktop Sutra's AIGlobe.tsx:
 * - 1,500-point golden-angle Fibonacci lattice + 900 organic shimmer particles
 * - Soft radial teal/violet aura matching Desktop Sutra
 * - 3-stop pole depth coloring (teal equator/top -> deep violet lower pole)
 * - Smooth 37-bar voice equalizer morph when LISTENING / SPEAKING
 */
@Composable
fun AIGlobe(
    aiState: AIState,
    audioRms: Float = 0f,
    modifier: Modifier = Modifier,
    activeAgent: String = "Indra",
    hasReplies: Boolean = false,
    sizeScale: Float = 1.0f,
    isWakeListening: Boolean = false,
    onClick: (() -> Unit)? = null
) {
    val colors = SutraTheme.colors
    val targetAccent = remember { floatArrayOf(45f, 212f, 191f) }
    val currentState by rememberUpdatedState(aiState)
    val currentWakeOn by rememberUpdatedState(isWakeListening)
    val currentAudioRms by rememberUpdatedState(audioRms)
    val currentHasReplies by rememberUpdatedState(hasReplies)
    val currentScale by rememberUpdatedState(sizeScale)
    val currentDark by rememberUpdatedState(colors.isDark)
    val currentOnClick by rememberUpdatedState(onClick)

    val particles = remember {
        val rng = Random(42)
        Array(N_TOTAL) { i ->
            val x: Float
            val y: Float
            val z: Float
            val th: Float
            if (i < N_LATTICE) {
                th = i * 2.39996f
                y = 1f - (2f * (i + 0.5f)) / N_LATTICE
                val r = sqrt(max(0f, 1f - y * y))
                x = cos(th) * r
                z = sin(th) * r
            } else {
                y = rng.nextFloat() * 2f - 1f
                val a = rng.nextFloat() * 6.2832f
                val r = sqrt(max(0f, 1f - y * y))
                x = cos(a) * r
                z = sin(a) * r
                th = a
            }
            val tier = if (y < -0.35f) 2 else if (y < 0.35f) 1 else 0
            GlobeParticle(
                x = x,
                y = y,
                z = z,
                a = th,
                k = tier,
                s = rng.nextFloat() * 40f,
                ex = i >= N_LATTICE,
                sx = (rng.nextFloat() - 0.5f) * 2.2f,
                sy = (rng.nextFloat() - 0.5f) * 2.2f,
                sz = (rng.nextFloat() - 0.5f) * 2.2f,
                dl = rng.nextFloat(),
                bi = rng.nextInt(N_BARS),
                bt = rng.nextFloat(),
                gs = if (rng.nextFloat() < 0.5f) -1f else 1f
            )
        }
    }

    val bars = remember { FloatArray(N_BARS) }
    var elapsedT by remember { mutableFloatStateOf(0f) }
    var lastFrameMs by remember { mutableLongStateOf(0L) }
    var ay by remember { mutableFloatStateOf(0f) }
    var spd by remember { mutableFloatStateOf(0.16f) }
    var amp by remember { mutableFloatStateOf(0.03f) }
    var flat by remember { mutableFloatStateOf(0f) }
    var bass by remember { mutableFloatStateOf(0f) }
    var mid by remember { mutableFloatStateOf(0f) }
    var aud by remember { mutableFloatStateOf(0f) }
    var ox by remember { mutableFloatStateOf(0f) }
    var dragOffsetX by remember { mutableFloatStateOf(0f) }
    var dragOffsetY by remember { mutableFloatStateOf(0f) }
    val smoothAccent = remember { floatArrayOf(45f, 212f, 191f) }
    var frameTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(Unit) {
        while (isActive) {
            withInfiniteAnimationFrameMillis { frameMs ->
                val dt = if (lastFrameMs == 0L) 0.016f
                else min(0.05f, max(0.001f, (frameMs - lastFrameMs) / 1000f))
                lastFrameMs = frameMs
                elapsedT += dt
                val T = elapsedT

                val effState = currentState
                val k = 1f - exp(-dt * 5f)
                val (ta, ts) = when (effState) {
                    AIState.IDLE -> 0.03f to 0.16f
                    AIState.LISTENING -> 0.055f to 0.30f
                    AIState.THINKING -> 0.065f to 0.90f
                    AIState.EXECUTING -> 0.075f to 1.05f
                    AIState.SPEAKING -> 0.06f to 0.42f
                    AIState.ERROR -> 0.08f to 0.95f
                }
                val voiceMode = if (effState == AIState.LISTENING || effState == AIState.SPEAKING) 1f else 0f
                flat += (voiceMode - flat) * (1f - exp(-dt * 3f))

                val liveRms = currentAudioRms.coerceIn(0f, 1f)
                val busy = effState == AIState.THINKING || effState == AIState.EXECUTING
                val w = 0.55f + 0.45f * sin(T * 8f) * sin(T * 2.7f)
                val w2 = 0.55f + 0.45f * sin(T * 10f + 1f) * sin(T * 3.3f)

                val tb: Float
                val tm: Float
                val tu: Float
                if (effState == AIState.LISTENING && liveRms > 0.02f) {
                    tb = min(1f, liveRms * 1.4f)
                    tm = min(1f, liveRms * 1.2f)
                    tu = min(1f, liveRms * 1.5f)
                } else {
                    tb = when {
                        effState == AIState.IDLE -> 0.02f
                        busy -> 0.22f
                        effState == AIState.SPEAKING -> 0.1f + 0.3f * w
                        else -> 0.1f + 0.25f * w
                    }
                    tm = when {
                        effState == AIState.IDLE -> 0.015f
                        busy -> 0.16f
                        effState == AIState.SPEAKING -> 0.08f + 0.25f * w2
                        else -> 0.08f + 0.2f * w2
                    }
                    tu = if (effState == AIState.IDLE) 0f else if (busy) 0.1f else 0.25f * w
                }

                val rateB = 1f - exp(-dt * if (tb > bass) 22f else 7f)
                val rateM = 1f - exp(-dt * if (tm > mid) 22f else 7f)
                val rateU = 1f - exp(-dt * if (tu > aud) 22f else 7f)
                bass += (tb - bass) * rateB
                mid += (tm - mid) * rateM
                aud += (tu - aud) * rateU

                for (b in 0 until N_BARS) {
                    val dist = abs(b - HALF_BARS) / HALF_BARS
                    val level = if (voiceMode > 0.5f) {
                        val ampFactor = if (liveRms > 0.02f) min(1f, 0.16f + liveRms * 1.45f) else w * 0.52f
                        (1f - 0.6f * dist) * ampFactor *
                            (0.35f + 0.65f * abs(sin(T * 5f + b * 0.7f) * sin(T * 2.3f + b * 0.33f + 1f)))
                    } else 0f
                    val tgt = 0.04f + 0.03f * sin(T * 2f + b * 0.5f) + level * 0.9f
                    bars[b] += (tgt - bars[b]) * (1f - exp(-dt * if (tgt > bars[b]) 25f else 7f))
                }

                spd += (ts - spd) * (1f - exp(-dt * if (ts > spd) 4f else 1.1f))
                ay += spd * dt
                amp += (ta - amp) * k
                for (c in 0..2) {
                    smoothAccent[c] += (targetAccent[c] - smoothAccent[c]) * k
                }
                dragOffsetX *= (1f - dt * 1.5f).coerceIn(0f, 1f)
                dragOffsetY *= (1f - dt * 1.5f).coerceIn(0f, 1f)
                ox += (dragOffsetX * 26f - ox) * k

                // Integrate particle glide cleanly in frame update
                val ca = cos(ay)
                val sa = sin(ay)
                val ax = 0.28f + dragOffsetY * 0.3f
                val cX = cos(ax)
                val sX = sin(ax)
                val off = bass * 0.3f + mid * 0.2f

                for (p in particles) {
                    if (p.ex && flat < 0.02f) continue
                    val e = min(1f, max(0f, (T - p.dl * 0.25f) / 0.55f))
                    val q = 1f - (1f - e).pow(3)
                    val f = (1f - q) * 0.16f
                    val d = (1f + amp * sin(p.y * 4f + T * 2.1f) * sin(p.a * 3f - T * 1.7f) +
                        off * 0.55f * sin(p.s + T * 3f)) * (0.88f + 0.12f * q)
                    val x0 = p.x * d + p.sx * f
                    val y0 = p.y * d + p.sy * f
                    val z0 = p.z * d + p.sz * f
                    val z1 = -x0 * sa + z0 * ca
                    var tx = x0 * ca + z0 * sa
                    var ty = y0 * cX - z1 * sX
                    var tz = y0 * sX + z1 * cX
                    if (voiceMode > 0.5f) {
                        tx = ((p.bi - HALF_BARS) / HALF_BARS) * 1.35f + sin(T * 3f + p.s) * 0.008f
                        ty = p.gs * p.bt * bars[p.bi] * 0.95f + sin(T * 4f + p.s) * 0.01f
                        tz = 0.5f + p.dl * 0.35f
                    }
                    if (!p.init) {
                        p.cx = tx
                        p.cy = ty
                        p.cz = tz
                        p.init = true
                    } else {
                        val r = if (voiceMode < 0.5f) 1f - exp(-dt * 12f) else 1f - exp(-dt * (4f + p.dl * 6f))
                        p.cx += (tx - p.cx) * r
                        p.cy += (ty - p.cy) * r
                        p.cz += (tz - p.cz) * r
                    }
                }
                frameTick++
            }
        }
    }

    Canvas(
        modifier = modifier
            .fillMaxSize()
            .pointerInput("tap") {
                detectTapGestures { currentOnClick?.invoke() }
            }
            .pointerInput("drag") {
                detectDragGestures { _, dragAmount ->
                    dragOffsetX = (dragOffsetX + dragAmount.x / 350f).coerceIn(-0.5f, 0.5f)
                    dragOffsetY = (dragOffsetY + dragAmount.y / 350f).coerceIn(-0.5f, 0.5f)
                }
            }
    ) {
        val unusedTick = frameTick
        val W = size.width
        val H = size.height
        if (W <= 0f || H <= 0f) return@Canvas

        val T = elapsedT
        val base = min(W, H * 0.92f)
        val R = base * (if (currentHasReplies) 0.30f else 0.34f) * currentScale
        val cx0 = W / 2f + ox
        val cy = H / 2f
        val sf = max(0.55f, min(1.25f, R / 200f))
        val iv = min(1f, T / 1.2f)

        val rc0 = smoothAccent[0].roundToInt().coerceIn(0, 255)
        val rc1 = smoothAccent[1].roundToInt().coerceIn(0, 255)
        val rc2 = smoothAccent[2].roundToInt().coerceIn(0, 255)

        // 1. Desktop Sutra soft radial mint/violet glow behind sphere
        val standbyBoost = if (currentWakeOn && currentState == AIState.IDLE) 0.04f else 0f
        val glowAlpha = ((0.18f + standbyBoost + amp * 0.9f + aud * 0.15f) * iv).coerceIn(0f, 0.48f)
        val auraRadius = R * 1.9f
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    Color(rc0 / 255f, rc1 / 255f, rc2 / 255f, glowAlpha),
                    Color(rc0 / 255f, rc1 / 255f, rc2 / 255f, 0f)
                ),
                center = Offset(cx0, cy),
                radius = auraRadius
            ),
            radius = auraRadius,
            center = Offset(cx0, cy)
        )

        // 2. Compute 3-stop particle palette matching Desktop AIGlobe.tsx
        val dc = if (currentDark) {
            floatArrayOf(
                min(255f, smoothAccent[0] * 0.95f),
                min(255f, smoothAccent[1] * 0.95f),
                min(255f, smoothAccent[2] * 0.95f)
            )
        } else {
            floatArrayOf(smoothAccent[0] * 0.56f, smoothAccent[1] * 0.56f, smoothAccent[2] * 0.56f)
        }
        val m1 = mixRgb(dc, VIOLET_TARGET, 0.35f)
        val m2 = mixRgb(dc, VIOLET_TARGET, 0.70f)
        val col0 = Color(dc[0] / 255f, dc[1] / 255f, dc[2] / 255f)
        val col1 = Color(m1[0] / 255f, m1[1] / 255f, m1[2] / 255f)
        val col2 = Color(m2[0] / 255f, m2[1] / 255f, m2[2] / 255f)
        val voiceMode = currentState == AIState.LISTENING ||
            currentState == AIState.SPEAKING

        for (p in particles) {
            val exA = if (p.ex) flat else 1f
            if (exA < 0.02f) continue

            val e = min(1f, max(0f, (T - p.dl * 0.25f) / 0.55f))
            val q = 1f - (1f - e).pow(3)
            val pf = 1f / (1f - min(p.cz, 2f) * 0.3f * (1f - 0.9f * flat))
            val dep = max(0f, min(1f, (p.cz + 1f) / 2f))
            val alpha = (min(
                1f,
                (0.32f + 0.68f * dep * dep) *
                    (0.72f + 0.28f * sin(T * 2.4f + p.s)) *
                    (0.25f + 0.75f * q) *
                    (1f + aud * 0.5f)
            ) * exA).coerceIn(0f, 1f)

            val tk = if (voiceMode) {
                val ya = abs(p.cy)
                if (ya > 0.55f) 2 else if (ya > 0.25f) 1 else 0
            } else p.k

            val baseColor = when (tk) {
                0 -> col0
                1 -> col1
                else -> col2
            }

            val s = (1.15f + dep * 2.15f) * sf * pf * (1f + aud * 0.85f)
            val radius = max(1.1f, s * 0.62f)
            drawCircle(
                color = baseColor.copy(alpha = alpha),
                radius = radius,
                center = Offset(cx0 + p.cx * R * pf, cy + p.cy * R * pf)
            )
        }
    }
}
