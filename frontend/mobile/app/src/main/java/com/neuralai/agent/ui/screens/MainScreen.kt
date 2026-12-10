package com.neuralai.agent.ui.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.neuralai.agent.core.AIState
import com.neuralai.agent.data.entities.ChatMessage
import com.neuralai.agent.services.WakeWordService
import com.neuralai.agent.ui.components.AIGlobe
import com.neuralai.agent.ui.components.CommandFeed
import com.neuralai.agent.ui.components.GeometricBackground
import com.neuralai.agent.ui.theme.SutraTheme

@Composable
fun MainScreen(
    aiState: AIState,
    systemStatus: String,
    messages: List<ChatMessage>,
    isProcessing: Boolean,
    currentSpeechText: String,
    audioRms: Float = 0f,
    isWakeListening: Boolean = false,
    onSendMessage: (String, List<com.neuralai.agent.ui.components.ChatAttachment>) -> Unit,
    onStopProcessing: () -> Unit,
    onMicClick: () -> Unit,
    onCameraClick: () -> Unit,
    @Suppress("UNUSED_PARAMETER") onGlobeClick: () -> Unit = {},
    @Suppress("UNUSED_PARAMETER") activeAgent: String = "Indra"
) {
    val colors = SutraTheme.colors
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    val liveWakeStatus by WakeWordService.liveStatus.collectAsState()

    fun checkOverlay() = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    fun checkBattery(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        return pm?.isIgnoringBatteryOptimizations(context.packageName) == true
    }

    var hasOverlayPerm by remember { mutableStateOf(checkOverlay()) }
    var isBatteryUnrestricted by remember { mutableStateOf(checkBattery()) }

    DisposableEffect(lifecycleOwner) {
        val obs = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                hasOverlayPerm = checkOverlay()
                isBatteryUnrestricted = checkBattery()
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
    ) {
        GeometricBackground(modifier = Modifier.fillMaxSize())

        Column(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentAlignment = Alignment.Center
            ) {
                AIGlobe(
                    aiState = aiState,
                    audioRms = audioRms,
                    activeAgent = activeAgent,
                    hasReplies = messages.isNotEmpty(),
                    sizeScale = if (isLandscape) 1.05f else 1.0f,
                    isWakeListening = isWakeListening,
                    modifier = Modifier.fillMaxSize()
                )
                if (isWakeListening && (!hasOverlayPerm || !isBatteryUnrestricted)) {
                    val needsOverlay = !hasOverlayPerm
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = colors.surface.copy(alpha = 0.92f),
                        border = BorderStroke(1.dp, colors.warning.copy(alpha = 0.55f)),
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 8.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .clickable {
                                if (needsOverlay && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                                    context.startActivity(
                                        Intent(
                                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                            Uri.parse("package:${context.packageName}")
                                        )
                                    )
                                } else {
                                    @SuppressLint("BatteryLife")
                                    val batIntent = Intent(
                                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                        Uri.parse("package:${context.packageName}")
                                    )
                                    try {
                                        context.startActivity(batIntent)
                                    } catch (_: Exception) {
                                        context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                                    }
                                }
                            }
                    ) {
                        Text(
                            text = if (needsOverlay) {
                                "Tap to enable Overlay for closed/outside-app use"
                            } else {
                                "Tap to allow Background Battery so wake works closed"
                            },
                            color = colors.warning,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp)
                        )
                    }
                }
                if (messages.isEmpty()) {
                    Text(
                        text = if (isWakeListening) {
                            liveWakeStatus.removePrefix("Indra • ").ifBlank { "Listening — say \"Hey Indra\"" }
                        } else {
                            "Indra is online — tap the mic button to enable wake listening"
                        },
                        color = colors.inkMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 8.dp)
                    )
                }
            }

            CommandFeed(
                messages = messages,
                isProcessing = isProcessing,
                currentSpeechText = currentSpeechText,
                isWakeListening = isWakeListening,
                onSendMessage = onSendMessage,
                onStopProcessing = onStopProcessing,
                onMicClick = onMicClick,
                onOpenLiveCamera = onCameraClick,
                maxMessagesHeight = if (isLandscape) 170.dp else 250.dp,
                modifier = if (isLandscape) Modifier.widthIn(max = 680.dp) else Modifier.fillMaxWidth()
            )
        }
    }
}
