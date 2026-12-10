package com.neuralai.agent.ui.components

import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.PriorityHigh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.neuralai.agent.core.AIState
import com.neuralai.agent.services.AssistantOverlayPhase
import com.neuralai.agent.services.AssistantTaskStep
import com.neuralai.agent.services.TaskStepState

private val RAINBOW_STOPS = listOf(
    Color(0xFFFF9F0A),
    Color(0xFFFF375F),
    Color(0xFFBF5AF2),
    Color(0xFF5E5CE6),
    Color(0xFF0A84FF),
    Color(0xFF64D2FF),
    Color(0xFF30D158),
    Color(0xFFFF9F0A)
)

private val RAINBOW_INTS = RAINBOW_STOPS.map { it.toArgb() }.toIntArray()

private class RotatingSweepBrush(private val angleDeg: Float) : ShaderBrush() {
    override fun createShader(size: Size): Shader {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val shader = SweepGradient(cx, cy, RAINBOW_INTS, null)
        val matrix = Matrix()
        matrix.setRotate(angleDeg, cx, cy)
        shader.setLocalMatrix(matrix)
        return shader
    }

    override fun equals(other: Any?): Boolean = other is RotatingSweepBrush && other.angleDeg == angleDeg
    override fun hashCode(): Int = angleDeg.hashCode()
}

/**
 * In-app rainbow perimeter glow + Desktop VoiceOverlay.tsx floating frosted-glass Command/Task Card.
 * Automatically yields to [SutraOverlayController] when the system-wide overlay is attached so it never doubles up.
 */
@Composable
fun RainbowEdgeOverlay(
    aiState: AIState,
    overlayPhase: AssistantOverlayPhase,
    audioRms: Float,
    title: String,
    commandText: String,
    tasks: List<AssistantTaskStep>,
    replyPreview: String,
    isSystemOverlayActive: Boolean,
    onDismissRequested: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val active = !isSystemOverlayActive &&
        (overlayPhase != AssistantOverlayPhase.HIDDEN || (aiState != AIState.IDLE && aiState != AIState.ERROR))

    AnimatedVisibility(
        visible = active,
        enter = fadeIn(tween(220)) + slideInVertically(tween(260)) { it / 6 },
        exit = fadeOut(tween(280)) + slideOutVertically(tween(240)) { it / 6 },
        modifier = modifier
    ) {
        val infiniteTransition = rememberInfiniteTransition(label = "rainbow_edge")
        val angle by infiniteTransition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 2800, easing = LinearEasing),
                repeatMode = RepeatMode.Restart
            ),
            label = "sweep_angle"
        )

        val rms = audioRms.coerceIn(0f, 1f)
        val brush = remember(angle) { RotatingSweepBrush(angle) }
        val hazePaint = remember {
            Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        }
        val midPaint = remember {
            Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        }
        val ringPath = remember { Path().apply { fillType = Path.FillType.EVEN_ODD } }
        val innerRect = remember { RectF() }

        val visibleTasks = tasks.takeLast(4)
        val doneCount = tasks.count { it.state == TaskStepState.DONE }
        val totalCount = tasks.size
        val targetProgress = when {
            overlayPhase == AssistantOverlayPhase.SPEAKING -> 1f
            totalCount > 0 -> (doneCount.toFloat() / totalCount.toFloat()).coerceIn(0.14f, 1f)
            aiState == AIState.THINKING || aiState == AIState.EXECUTING -> 0.55f
            else -> 0.30f
        }
        val smoothProgress by animateFloatAsState(
            targetValue = targetProgress,
            animationSpec = tween(350),
            label = "ov_progress"
        )

        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(active) {
                    detectTapGestures { onDismissRequested() }
                }
        ) {
            // 1. Desktop-style GPU-blurred diffused Rainbow Edge Bloom (zero crisp stroke lines)
            Canvas(
                modifier = Modifier
                    .fillMaxSize()
                    .blur(radius = 24.dp, edgeTreatment = BlurredEdgeTreatment.Rectangle)
            ) {
                val boost = rms * 7.dp.toPx()
                val outOff = 48.dp.toPx()
                val shader = brush.createShader(size)
                drawIntoCanvas { canvas ->
                    ringPath.reset()
                    ringPath.addRect(-outOff, -outOff, size.width + outOff, size.height + outOff, Path.Direction.CW)
                    val inset = 12.dp.toPx() + boost
                    innerRect.set(inset, inset, size.width - inset, size.height - inset)
                    ringPath.addRoundRect(innerRect, 42.dp.toPx(), 42.dp.toPx(), Path.Direction.CCW)
                    hazePaint.shader = shader
                    hazePaint.alpha = 105
                    canvas.nativeCanvas.drawPath(ringPath, hazePaint)
                }
            }
            Canvas(
                modifier = Modifier
                    .fillMaxSize()
                    .blur(radius = 11.dp, edgeTreatment = BlurredEdgeTreatment.Rectangle)
            ) {
                val boost = rms * 4.dp.toPx()
                val outOff = 48.dp.toPx()
                val shader = brush.createShader(size)
                drawIntoCanvas { canvas ->
                    ringPath.reset()
                    ringPath.addRect(-outOff, -outOff, size.width + outOff, size.height + outOff, Path.Direction.CW)
                    val inset = 4.5.dp.toPx() + boost
                    innerRect.set(inset, inset, size.width - inset, size.height - inset)
                    ringPath.addRoundRect(innerRect, 34.dp.toPx(), 34.dp.toPx(), Path.Direction.CCW)
                    midPaint.shader = shader
                    midPaint.alpha = 215
                    canvas.nativeCanvas.drawPath(ringPath, midPaint)
                }
            }

            // 2. Desktop-Style Floating Frosted Command Card (.ov-card)
            if (overlayPhase != AssistantOverlayPhase.HIDDEN || visibleTasks.isNotEmpty()) {
                val failedCount = visibleTasks.count { it.state == TaskStepState.FAILED }
                val finishedCount = doneCount + failedCount
                val badgeText = when {
                    overlayPhase == AssistantOverlayPhase.RESPONDING -> "Ready"
                    overlayPhase == AssistantOverlayPhase.LISTENING -> "Listening"
                    totalCount > 0 && finishedCount >= totalCount && failedCount > 0 -> "Failed"
                    totalCount > 0 && doneCount >= totalCount && overlayPhase == AssistantOverlayPhase.SPEAKING -> "All done"
                    totalCount > 0 -> "$doneCount / $totalCount"
                    overlayPhase == AssistantOverlayPhase.SPEAKING -> "Responding"
                    else -> "Working"
                }
                val isFailedBadge = badgeText == "Failed" || failedCount > 0
                val isDoneBadge = badgeText == "All done" && !isFailedBadge

                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = Color(0xF0FAFAFF),
                    border = BorderStroke(1.dp, Color(0xBFFFFFFF)),
                    shadowElevation = 14.dp,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(horizontal = 16.dp, vertical = 72.dp)
                        .widthIn(max = 460.dp)
                        .fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        // Header Row (.ov-hd)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .rotate(angle * 1.4f)
                                    .clip(CircleShape)
                                    .background(Brush.sweepGradient(RAINBOW_STOPS)),
                                contentAlignment = Alignment.Center
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(18.dp)
                                        .clip(CircleShape)
                                        .background(Color(0x73FFFFFF))
                                )
                            }

                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = title.ifBlank { "Indra Assistant" },
                                    color = Color(0xFF1D1B2E),
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    text = commandText.ifBlank { "Speak your command..." },
                                    color = Color(0xFF5B5775),
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }

                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = when {
                                    isFailedBadge -> Color(0x22D32F2F)
                                    isDoneBadge -> Color(0x2222A04B)
                                    else -> Color(0x205E5CE6)
                                }
                            ) {
                                Text(
                                    text = badgeText,
                                    color = when {
                                        isFailedBadge -> Color(0xFFC62828)
                                        isDoneBadge -> Color(0xFF1B7F3A)
                                        else -> Color(0xFF4B49C9)
                                    },
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                                )
                            }
                        }

                        // Rainbow Progress Bar (.ov-pg)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(4.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(Color(0x1A281E5A))
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxHeight()
                                    .fillMaxWidth(smoothProgress)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(Brush.horizontalGradient(RAINBOW_STOPS))
                            )
                        }

                        // Task Checklist (.ov-list)
                        if (visibleTasks.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                visibleTasks.forEach { step ->
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(
                                                if (step.state == TaskStepState.ACTIVE) Color(0xB8FFFFFF)
                                                else Color.Transparent
                                            )
                                            .padding(horizontal = 8.dp, vertical = 5.dp)
                                    ) {
                                        when (step.state) {
                                            TaskStepState.DONE -> Box(
                                                modifier = Modifier
                                                    .size(20.dp)
                                                    .clip(CircleShape)
                                                    .background(Color(0xFF22A04B)),
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Icon(
                                                    Icons.Default.Check,
                                                    contentDescription = "Done",
                                                    tint = Color.White,
                                                    modifier = Modifier.size(13.dp)
                                                )
                                            }
                                            TaskStepState.FAILED -> Box(
                                                modifier = Modifier
                                                    .size(20.dp)
                                                    .clip(CircleShape)
                                                    .background(Color(0xFFFF375F)),
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Icon(
                                                    Icons.Default.PriorityHigh,
                                                    contentDescription = "Failed",
                                                    tint = Color.White,
                                                    modifier = Modifier.size(13.dp)
                                                )
                                            }
                                            TaskStepState.ACTIVE -> CircularProgressIndicator(
                                                modifier = Modifier.size(20.dp),
                                                strokeWidth = 2.2.dp,
                                                color = Color(0xFF5E5CE6),
                                                trackColor = Color(0x385E5CE6)
                                            )
                                            TaskStepState.PENDING -> Box(
                                                modifier = Modifier
                                                    .size(20.dp)
                                                    .clip(CircleShape)
                                                    .border(1.5.dp, Color(0x483C3264), CircleShape)
                                            )
                                        }

                                        Text(
                                            text = step.label,
                                            color = if (step.state == TaskStepState.PENDING) {
                                                Color(0x881D1B2E)
                                            } else {
                                                Color(0xFF1D1B2E)
                                            },
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f)
                                        )

                                        Text(
                                            text = step.agentName,
                                            color = Color(0xFF5B5775),
                                            fontSize = 11.sp
                                        )
                                    }
                                }
                            }
                        }

                        if (replyPreview.isNotBlank()) {
                            HorizontalDivider(color = Color(0x181E1A41))
                            Text(
                                text = replyPreview.replace('\n', ' ').trim(),
                                color = Color(0xFF2A2842),
                                fontSize = 12.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }
    }
}
