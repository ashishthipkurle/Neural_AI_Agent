package com.neuralai.agent.services

import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * Transparent lock-screen overlay host so Sutra's diffused rainbow perimeter halo and floating
 * command card render cleanly over Keyguard and illuminate the screen when woken from sleep.
 */
class WakeOverlayActivity : ComponentActivity() {

    companion object {
        @Volatile
        var isActiveVisible: Boolean = false
            private set
    }

    private data class OverlaySnapshot(
        val phase: AssistantOverlayPhase,
        val title: String,
        val command: String,
        val tasks: List<AssistantTaskStep>,
        val reply: String,
        val rms: Float
    )

    private var edgeView: RainbowEdgeView? = null

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        isActiveVisible = true
        WakeWordService.onLockOverlayShown()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }

        window.addFlags(
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        )
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        val view = RainbowEdgeView(this) {
            WakeWordService.cancelActiveInteraction()
            finishQuietly()
        }
        view.startAnim()
        edgeView = view
        setContentView(view)

        lifecycleScope.launch {
            launch {
                combine(
                    WakeWordService.overlayPhase,
                    WakeWordService.overlayTitle,
                    WakeWordService.overlayCommand,
                    WakeWordService.overlayTasks,
                    WakeWordService.overlayReply
                ) { phase, title, command, tasks, reply ->
                    OverlaySnapshot(
                        phase = phase,
                        title = title,
                        command = command,
                        tasks = tasks,
                        reply = reply,
                        rms = WakeWordService.audioRms.value
                    )
                }.collect { snap ->
                    if (snap.phase == AssistantOverlayPhase.HIDDEN) {
                        finishQuietly()
                    } else {
                        edgeView?.update(
                            newPhase = snap.phase,
                            newTitle = snap.title,
                            newCommand = snap.command,
                            newTasks = snap.tasks,
                            newReply = snap.reply,
                            rms = snap.rms
                        )
                    }
                }
            }
            launch {
                WakeWordService.audioRms.collect { rms ->
                    edgeView?.setRms(rms)
                }
            }
        }
    }

    private fun finishQuietly() {
        if (!isFinishing) {
            finish()
            @Suppress("DEPRECATION")
            overridePendingTransition(0, 0)
        }
    }

    override fun onDestroy() {
        isActiveVisible = false
        edgeView?.stopAnim()
        edgeView = null
        super.onDestroy()
    }
}
