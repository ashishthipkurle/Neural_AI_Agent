package com.neuralai.agent.services

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.neuralai.agent.MainActivity
import com.neuralai.agent.R
import com.neuralai.agent.core.AIState
import com.neuralai.agent.core.NeuralAgent
import com.neuralai.agent.core.StateMachine
import com.neuralai.agent.core.llm.OllamaClient
import com.neuralai.agent.core.llm.SutraPromptHooks
import com.neuralai.agent.core.voice.SutraSoundCue
import com.neuralai.agent.core.voice.TTSEngine
import com.neuralai.agent.core.voice.VoskSpeechEngine
import com.neuralai.agent.data.entities.ChatMessage
import com.neuralai.agent.data.repository.ChatRepository
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream
import java.util.Locale
import javax.inject.Inject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Always-on Sutra / Indra wake-word & hands-free voice assistant service.
 *
 * Completely eliminates the Android SpeechRecognizer mic-on / mic-off beep loop:
 * - Passive standby & command recording run on raw [AudioRecord] (16 kHz PCM-16) with an
 *   840 ms circular pre-roll ring buffer so no opening syllable ("Hey Indra") is ever clipped
 *   and zero system chimes are emitted during silence or transitions.
 * - Live microphone energy continuously drives [_audioRms] for [AIGlobe]'s 37-bar audio graph.
 * - Only real spoken segments are transcribed (via [OllamaClient.transcribeSpeechWav] when a
 *   Gemini/Groq/OpenAI key is set, or buffered [RecognizerIntent.EXTRA_AUDIO_SOURCE] pipe on
 *   Android 13+ when offline/local-only).
 * - Only [SutraSoundCue] plays the loud ascending Mic-ON melody, command-ready chime, and
 *   descending Mic-OFF melody.
 * - Drives both [SutraOverlayController] (over Home Screen / other apps) and [RainbowEdgeOverlay]
 *   (in-app fallback) with Desktop VoiceOverlay.tsx card telemetry.
 */
@AndroidEntryPoint
class WakeWordService : Service() {

    @Inject lateinit var neuralAgent: NeuralAgent
    @Inject lateinit var chatRepository: ChatRepository
    @Inject lateinit var ttsEngine: TTSEngine
    @Inject lateinit var stateMachine: StateMachine
    @Inject lateinit var ollamaClient: OllamaClient
    @Inject lateinit var voskEngine: VoskSpeechEngine

    companion object {
        const val TAG = "WakeWordService"
        const val CHANNEL_ID = "wake_word_channel"
        const val NOTIFICATION_ID = 2
        const val ACTION_STOP = "com.neuralai.agent.ACTION_STOP_WAKE_SERVICE"
        const val ACTION_WAKE_DETECTED = "com.neuralai.agent.WAKE_DETECTED"
        const val EXTRA_COMMAND_TEXT = "command_text"

        private const val SAMPLE_RATE_HZ = 16000
        private const val FRAME_SAMPLES = 320 // 20 ms per frame at 16 kHz
        private const val PRE_ROLL_FRAMES = 42 // 840 ms pre-roll so wake words never clip

        private val WAKE_WORDS = listOf(
            // High-precision two-word wake phrases (avoid short "hi inda" / "in the" conversation lookalikes)
            "hey indra", "hello indra", "ok indra", "okay indra",
            "hey sutra", "hello sutra", "ok sutra", "okay sutra",
            "hey sootra", "hey suthra",
            "hey bro", "hii bro", "hi bro", "heyy bro", "high bro", "hello bro",
            // Verified Vosk en-IN phonetic two-word equivalents from Gr.fst
            "hey indira", "hello indira", "ok indira",
            "hey intra", "ok intra",
            "hey supra", "hello supra", "ok supra",
            "hey suter", "ok suter",
            "hey neural", "hello neural", "ok neural", "okay neural"
        )
        private val WAKE_WORDS_BY_LEN = WAKE_WORDS.sortedByDescending { it.length }

        private val SHORT_WAKE_ACKS = listOf(
            "Yes, sir.",
            "Ready, sir.",
            "Yes, sir."
        )
        private const val PREF_LAST_LONG_GREETING_MS = "last_long_wake_greeting_ms"
        private const val LONG_GREETING_INTERVAL_MS = 3L * 60L * 60L * 1000L + 30L * 60L * 1000L // 3.5 hours

        private val _isListening = MutableStateFlow(false)
        val isListening: StateFlow<Boolean> = _isListening.asStateFlow()

        private val _isServiceRunning = MutableStateFlow(false)
        val isServiceRunning: StateFlow<Boolean> = _isServiceRunning.asStateFlow()

        private val _instance = MutableStateFlow<WakeWordService?>(null)
        val instance: StateFlow<WakeWordService?> = _instance.asStateFlow()

        private val _wakeCommand = MutableSharedFlow<String>(extraBufferCapacity = 4)
        val wakeCommand: SharedFlow<String> = _wakeCommand.asSharedFlow()

        private val _audioRms = MutableStateFlow(0f)
        val audioRms: StateFlow<Float> = _audioRms.asStateFlow()

        private val _partialSpeech = MutableStateFlow("")
        val partialSpeech: StateFlow<String> = _partialSpeech.asStateFlow()

        private val _overlayPhase = MutableStateFlow(AssistantOverlayPhase.HIDDEN)
        val overlayPhase: StateFlow<AssistantOverlayPhase> = _overlayPhase.asStateFlow()

        private val _overlayTitle = MutableStateFlow("Indra Assistant")
        val overlayTitle: StateFlow<String> = _overlayTitle.asStateFlow()

        private val _overlayCommand = MutableStateFlow("")
        val overlayCommand: StateFlow<String> = _overlayCommand.asStateFlow()
        val overlayCaption: StateFlow<String> get() = _overlayCommand

        private val _overlayTasks = MutableStateFlow<List<AssistantTaskStep>>(emptyList())
        val overlayTasks: StateFlow<List<AssistantTaskStep>> = _overlayTasks.asStateFlow()

        private val _overlayReply = MutableStateFlow("")
        val overlayReply: StateFlow<String> = _overlayReply.asStateFlow()

        private val _isSystemOverlayAttached = MutableStateFlow(false)
        val isSystemOverlayAttached: StateFlow<Boolean> = _isSystemOverlayAttached.asStateFlow()

        private val _liveStatus = MutableStateFlow("Starting listener...")
        val liveStatus: StateFlow<String> = _liveStatus.asStateFlow()

        @Volatile
        var activeSessionId: String = "default"

        @Volatile
        var activeWakeTimeMs: Long = 0L
        const val WAKE_WINDOW_MS = 20000L

        @Volatile
        private var manualTriggerRequested: Boolean = false

        fun extendWakeWindow() {
            activeWakeTimeMs = System.currentTimeMillis()
        }

        /** Triggers the wake greeting -> command -> overlay flow immediately. */
        fun triggerWakeFromUi() {
            manualTriggerRequested = true
        }

        /** Stops any active overlay, TTS speech, chime, listening, or execution immediately. */
        fun cancelActiveInteraction() {
            _instance.value?.dismissOverlayAndCancelTurn()
        }

        internal fun onLockOverlayShown() {
            _instance.value?.hideWindowManagerOverlayForLockHost()
        }

        fun updateOverlayTelemetry(
            phase: AssistantOverlayPhase,
            title: String = _overlayTitle.value,
            commandText: String = _overlayCommand.value,
            tasks: List<AssistantTaskStep> = _overlayTasks.value,
            replyPreview: String = _overlayReply.value
        ) {
            _overlayPhase.value = phase
            _overlayTitle.value = title
            _overlayCommand.value = commandText
            _overlayTasks.value = tasks
            _overlayReply.value = replyPreview
            val svc = _instance.value
            if (svc != null) {
                svc.syncSystemOverlay(phase, title, commandText, tasks, replyPreview)
            } else {
                _isSystemOverlayAttached.value = false
            }
        }
    }

    private data class WakeHit(val commandAfterWake: String)

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var mainLoopJob: Job? = null
    private var activeTurnJob: Job? = null

    @Volatile
    private var turnCancelled = false

    @Volatile
    private var isRunning = false

    private var audioManager: AudioManager? = null
    private var overlayController: SutraOverlayController? = null
    private var fallbackRecognizer: SpeechRecognizer? = null
    private var activeGoogleRecognizer: SpeechRecognizer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var screenWakeLock: PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        val hasMic = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) {
            Log.w(TAG, "RECORD_AUDIO permission missing; stopping WakeWordService.")
            stopSelf()
            return
        }

        createNotificationChannel()
        try {
            val notification = buildNotification("Indra • Starting microphone...")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start foreground mic service: ${e.message}", e)
            stopSelf()
            return
        }

        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        try {
            audioManager?.let { am ->
                if (am.mode == AudioManager.MODE_IN_COMMUNICATION) {
                    am.mode = AudioManager.MODE_NORMAL
                }
            }
        } catch (_: Exception) {
        }

        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sutra::WakeWordLock")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: Exception) {
            Log.w(TAG, "WakeLock acquire skipped: ${e.message}")
        }

        overlayController = SutraOverlayController(this) {
            dismissOverlayAndCancelTurn()
        }
        _instance.value = this
        isRunning = true
        _isServiceRunning.value = true
        _isListening.value = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
                .edit()
                .putBoolean("wake_mic_enabled", false)
                .apply()
            stopSelf()
            return START_NOT_STICKY
        }
        val hasMic = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (mainLoopJob == null) {
            mainLoopJob = serviceScope.launch {
                // Arm passive wake-word listening quietly; wake melody plays when wake word is spoken
                delay(150)
                if (!isRunning) return@launch
                runWakeWordMainLoop()
            }
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        val wakeEnabled = getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
            .getBoolean("wake_mic_enabled", true)
        if (wakeEnabled) {
            scheduleServiceRestart()
            AccessibilityControlService.ensureWakeServiceRunning(applicationContext, forceNow = true)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        isRunning = false
        turnCancelled = true
        manualTriggerRequested = false
        try { neuralAgent.cancelActiveExecution() } catch (_: Exception) {}
        activeTurnJob?.cancel()
        activeTurnJob = null
        mainLoopJob?.cancel()
        mainLoopJob = null
        destroyFallbackRecognizer()
        SutraSoundCue.stopActive()
        try { ttsEngine.stopSpeaking() } catch (_: Exception) {}

        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
        releaseScreenWakeLock()
        screenWakeLock = null

        publishOverlayState(
            phase = AssistantOverlayPhase.HIDDEN,
            title = "Indra Assistant",
            commandText = "",
            tasks = emptyList(),
            replyPreview = ""
        )

        _isListening.value = false
        _isServiceRunning.value = false
        _audioRms.value = 0f
        _partialSpeech.value = ""
        _isSystemOverlayAttached.value = false
        _instance.value = null

        serviceScope.cancel()

        val wakeStillEnabled = getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
            .getBoolean("wake_mic_enabled", false)
        if (wakeStillEnabled) {
            scheduleServiceRestart()
            AccessibilityControlService.ensureWakeServiceRunning(applicationContext, forceNow = true)
        } else {
            SutraSoundCue.playMicOffMelodyAsync(applicationContext)
        }
        super.onDestroy()
    }

    private fun scheduleServiceRestart() {
        try {
            val restartIntent = Intent(applicationContext, WakeWordService::class.java).apply {
                putExtra("quiet_restart", true)
            }
            val flags = PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
            val pending = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                PendingIntent.getForegroundService(applicationContext, 9001, restartIntent, flags)
            } else {
                PendingIntent.getService(applicationContext, 9001, restartIntent, flags)
            }
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            am?.setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + 650L,
                pending
            )
        } catch (e: Exception) {
            Log.w(TAG, "Could not schedule WakeWordService restart: ${e.message}")
        }
    }

    fun dismissOverlayAndCancelTurn() {
        turnCancelled = true
        try { neuralAgent.cancelActiveExecution() } catch (_: Exception) {}
        activeTurnJob?.cancel(kotlinx.coroutines.CancellationException("User tapped overlay to cancel"))
        try { ttsEngine.stopSpeaking() } catch (_: Exception) {}
        SutraSoundCue.stopActive()
        mainHandler.post {
            try {
                activeGoogleRecognizer?.cancel()
                activeGoogleRecognizer?.destroy()
            } catch (_: Exception) {
            }
            activeGoogleRecognizer = null
        }
        destroyFallbackRecognizer()
        releaseScreenWakeLock()
        mainHandler.post {
            publishOverlayState(
                phase = AssistantOverlayPhase.HIDDEN,
                title = "Indra Assistant",
                commandText = "",
                tasks = emptyList(),
                replyPreview = ""
            )
            _partialSpeech.value = ""
            _audioRms.value = 0f
            stateMachine.setState(AIState.IDLE, "READY")
            if (isRunning) {
                updateNotification("Indra • Listening")
            }
        }
    }

    internal fun hideWindowManagerOverlayForLockHost() {
        mainHandler.post {
            overlayController?.hide()
            if (_overlayPhase.value != AssistantOverlayPhase.HIDDEN) {
                _isSystemOverlayAttached.value = true
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun wakeDisplayAndShowLockOverlayIfNeeded() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            val screenOff = pm != null && !pm.isInteractive
            val locked = km?.isKeyguardLocked == true
            if (screenOff) {
                if (screenWakeLock == null) {
                    screenWakeLock = pm?.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                            PowerManager.ACQUIRE_CAUSES_WAKEUP or
                            PowerManager.ON_AFTER_RELEASE,
                        "Sutra::ScreenWakeLock"
                    )?.apply {
                        setReferenceCounted(false)
                    }
                }
                screenWakeLock?.acquire(22_000L)
                Log.i(TAG, "Screen WakeLock acquired to wake display")
            }
            if ((screenOff || locked) && !WakeOverlayActivity.isActiveVisible) {
                val intent = Intent(applicationContext, WakeOverlayActivity::class.java).apply {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_NO_ANIMATION or
                            Intent.FLAG_ACTIVITY_SINGLE_TOP
                    )
                }
                startActivity(intent)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Lock-screen overlay launch warning: ${e.message}")
        }
    }

    private fun releaseScreenWakeLock() {
        try {
            if (screenWakeLock?.isHeld == true) {
                screenWakeLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun nextWakeGreetingText(): String {
        val prefs = getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val lastLong = prefs.getLong(PREF_LAST_LONG_GREETING_MS, 0L)
        if (lastLong == 0L || (now - lastLong) >= LONG_GREETING_INTERVAL_MS) {
            prefs.edit().putLong(PREF_LAST_LONG_GREETING_MS, now).apply()
            val hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
            return when {
                hour in 5..11 -> "Good morning, sir. How may I assist you?"
                hour in 12..16 -> "Good afternoon, sir. How may I assist you?"
                else -> "Good evening, sir. How may I assist you?"
            }
        }
        return SHORT_WAKE_ACKS.random()
    }

    // =========================================================================
    // MAIN ASSISTANT LOOP (ZERO-BEEP AUDIO CAPTURE -> WAKE -> RESPOND -> EXECUTE)
    // =========================================================================

    private suspend fun runWakeWordMainLoop() {
        var sourceIndex = 0
        val voskReady = voskEngine.ensureModel() != null
        val engineLabel = buildString {
            append(if (voskReady) "Offline en-IN" else "Basic")
            if (ollamaClient.hasCloudAudioStt()) append(" + ${ollamaClient.activeSttLabel()}")
        }
        while (isRunning && currentCoroutineContext().isActive) {
            turnCancelled = false
            _isListening.value = true
            _partialSpeech.value = ""
            updateNotification("Indra • Listening ($engineLabel)")

            val (wakeHit, nextSourceIdx) = awaitPassiveWakeViaAudioRecord(sourceIndex)
            sourceIndex = nextSourceIdx
            if (!isRunning) break
            if (wakeHit == null) {
                delay(200)
                continue
            }

            turnCancelled = false
            val turnJob = serviceScope.launch {
                executeWakeTurn(wakeHit)
            }
            activeTurnJob = turnJob
            try {
                turnJob.join()
            } finally {
                activeTurnJob = null
                turnCancelled = false
            }
            if (!isRunning) break
            delay(260) // Let TTS speaker echo fade cleanly before resuming AudioRecord standby
        }
    }

    private suspend fun executeWakeTurn(wakeHit: WakeHit) {
        try {
            extendWakeWindow()
            _isListening.value = true
            stateMachine.setState(AIState.LISTENING, "WAKE DETECTED")

            var activeCommand = wakeHit.commandAfterWake.trim()
            var lastLangTag = ollamaClient.getVoiceLanguageTag()
            val greeting = if (activeCommand.isBlank()) nextWakeGreetingText() else ""

            // Turn on display and mount lock-screen overlay host if phone is asleep/locked
            mainHandler.post { wakeDisplayAndShowLockOverlayIfNeeded() }

            // Show Desktop-style rainbow halo & play wake confirmation melody when woken
            val wakeSubtitle = if (activeCommand.isBlank()) greeting else activeCommand
            publishOverlayState(
                phase = AssistantOverlayPhase.RESPONDING,
                title = "Indra Assistant",
                commandText = wakeSubtitle,
                tasks = emptyList(),
                replyPreview = ""
            )
            updateNotification("Indra • Wake detected")
            SutraSoundCue.playMicOnMelody(applicationContext)
            if (!isRunning || turnCancelled) return

            if (activeCommand.isBlank()) {
                updateNotification("Indra • $greeting")
                withContext(Dispatchers.Main) {
                    ttsEngine.speakAndWaitForCompletion(greeting, preferredLangTag = lastLangTag)
                }
                if (!isRunning || turnCancelled) return
            }

            turnLoop@ while (isRunning && !turnCancelled) {
                if (activeCommand.isBlank()) {
                    var missedAttempts = 0
                    while (isRunning && !turnCancelled) {
                        SutraSoundCue.playCommandReadyChime(applicationContext)
                        delay(60)
                        if (!isRunning || turnCancelled) return

                        publishOverlayState(
                            phase = AssistantOverlayPhase.LISTENING,
                            title = if (missedAttempts == 0) "Indra Listening" else "Listening Again",
                            commandText = if (missedAttempts == 0) "Speak your command..." else "Please say your command again...",
                            tasks = emptyList(),
                            replyPreview = ""
                        )
                        _partialSpeech.value = ""
                        updateNotification("Indra • Listening for command...")

                        val captured = captureAndTranscribeCommand().trim()
                        _partialSpeech.value = ""
                        if (!isRunning || turnCancelled) return

                        if (captured.isNotBlank() && !neuralAgent.isUnclearSttNoise(captured)) {
                            activeCommand = captured
                            break
                        }

                        missedAttempts++
                        if (missedAttempts > 2) {
                            val byePrompt = "Say Hey Indra or Hey Bro anytime."
                            publishOverlayState(
                                phase = AssistantOverlayPhase.RESPONDING,
                                title = "Indra Assistant",
                                commandText = "No command heard",
                                tasks = emptyList(),
                                replyPreview = byePrompt
                            )
                            delay(700)
                            return
                        }

                        val retryPrompt = retryPromptForLang(lastLangTag, missedAttempts)
                        publishOverlayState(
                            phase = AssistantOverlayPhase.RESPONDING,
                            title = "Didn't Catch That",
                            commandText = "Didn't catch that",
                            tasks = emptyList(),
                            replyPreview = retryPrompt
                        )
                        updateNotification("Indra • Asking again...")
                        withContext(Dispatchers.Main) {
                            ttsEngine.speakAndWaitForCompletion(retryPrompt, preferredLangTag = lastLangTag)
                        }
                        if (!isRunning || turnCancelled) return
                    }
                }

                val command = activeCommand
                activeCommand = ""
                extendWakeWindow()

                val detectedLang = SutraPromptHooks.detectLanguageHint(command, ollamaClient.getVoiceLanguageTag())
                if (detectedLang.tag.isNotBlank()) {
                    lastLangTag = detectedLang.tag
                }

                // Execute command with live step telemetry on Desktop-style frosted card
                val initialLabel = command.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }
                publishOverlayState(
                    phase = AssistantOverlayPhase.THINKING,
                    title = "Executing Command",
                    commandText = command,
                    tasks = listOf(
                        AssistantTaskStep(
                            id = "step_init",
                            label = if (initialLabel.length > 64) initialLabel.take(61) + "..." else initialLabel,
                            agentName = "Indra",
                            state = TaskStepState.ACTIVE
                        )
                    ),
                    replyPreview = ""
                )
                stateMachine.setState(AIState.EXECUTING, "EXECUTING")
                updateNotification("Indra • ${command.take(48)}")

                val session = activeSessionId
                try {
                    chatRepository.addMessage(ChatMessage(text = command, sender = "user", sessionId = session))
                } catch (e: Exception) {
                    Log.w(TAG, "Failed saving user command: ${e.message}")
                }
                _wakeCommand.tryEmit(command)

                val response = try {
                    neuralAgent.processInput(
                        input = command,
                        sessionId = session,
                        speakResult = false,
                        onStepUpdate = { steps ->
                            mainHandler.post {
                                if (!isRunning || turnCancelled) return@post
                                val title = if (steps.size > 1) "Running ${steps.size} steps" else "Executing Command"
                                publishOverlayState(
                                    phase = AssistantOverlayPhase.EXECUTING,
                                    title = title,
                                    commandText = command,
                                    tasks = steps,
                                    replyPreview = ""
                                )
                            }
                        }
                    )
                } catch (e: Exception) {
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    Log.e(TAG, "Command execution error: ${e.message}", e)
                    publishOverlayState(
                        phase = AssistantOverlayPhase.EXECUTING,
                        title = "Execution Error",
                        commandText = command,
                        tasks = listOf(
                            AssistantTaskStep(
                                id = "step_err",
                                label = command.take(56),
                                agentName = "Indra",
                                state = TaskStepState.FAILED
                            )
                        ),
                        replyPreview = e.message ?: "Command failed"
                    )
                    "Error encountered, sir: ${e.message ?: "unknown error"}"
                }

                if (!isRunning || turnCancelled) return

                try {
                    chatRepository.addMessage(ChatMessage(text = response, sender = "agent", sessionId = session))
                } catch (e: Exception) {
                    Log.w(TAG, "Failed saving reply: ${e.message}")
                }

                val completedSteps = _overlayTasks.value.map { step ->
                    if (step.state == TaskStepState.ACTIVE || step.state == TaskStepState.PENDING) {
                        step.copy(state = TaskStepState.DONE)
                    } else {
                        step
                    }
                }
                val cleanReply = response.replace(Regex("[*#`]+"), "").replace(Regex("\\s+"), " ").trim()

                publishOverlayState(
                    phase = AssistantOverlayPhase.SPEAKING,
                    title = "Indra",
                    commandText = command,
                    tasks = completedSteps,
                    replyPreview = cleanReply.take(200)
                )
                stateMachine.setState(AIState.SPEAKING, "SPEAKING REPLY")
                updateNotification("Indra • Replying...")

                val replyLangHint = SutraPromptHooks.detectLanguageHint(response, lastLangTag)
                withContext(Dispatchers.Main) {
                    ttsEngine.speakAndWaitForCompletion(response, preferredLangTag = replyLangHint.tag)
                }
                if (!isRunning || turnCancelled) return

                // If user asked a question / conversational query, wait silently in listening mode for follow-up
                if (neuralAgent.isQuestionOrConversationalTurn(command, response)) {
                    SutraSoundCue.playCommandReadyChime(applicationContext)
                    delay(60)
                    if (!isRunning || turnCancelled) return

                    publishOverlayState(
                        phase = AssistantOverlayPhase.LISTENING,
                        title = "Indra Listening",
                        commandText = "Ask next question or command...",
                        tasks = completedSteps,
                        replyPreview = cleanReply.take(200)
                    )
                    _partialSpeech.value = ""
                    updateNotification("Indra • Listening for follow-up...")

                    val followUp = captureAndTranscribeCommand(isFollowUp = true).trim()
                    _partialSpeech.value = ""
                    if (!isRunning || turnCancelled || followUp.isBlank()) {
                        break@turnLoop
                    }
                    if (isConversationDonePhrase(followUp)) {
                        val closing = closingReplyForLang(replyLangHint.tag)
                        publishOverlayState(
                            phase = AssistantOverlayPhase.SPEAKING,
                            title = "Indra",
                            commandText = followUp,
                            tasks = emptyList(),
                            replyPreview = closing
                        )
                        withContext(Dispatchers.Main) {
                            ttsEngine.speakAndWaitForCompletion(closing, preferredLangTag = replyLangHint.tag)
                        }
                        delay(350)
                        break@turnLoop
                    }
                    if (neuralAgent.isUnclearSttNoise(followUp)) {
                        val retryPrompt = retryPromptForLang(replyLangHint.tag, 1)
                        publishOverlayState(
                            phase = AssistantOverlayPhase.RESPONDING,
                            title = "Didn't Catch That",
                            commandText = "Didn't catch that",
                            tasks = emptyList(),
                            replyPreview = retryPrompt
                        )
                        withContext(Dispatchers.Main) {
                            ttsEngine.speakAndWaitForCompletion(retryPrompt, preferredLangTag = replyLangHint.tag)
                        }
                        continue@turnLoop
                    }
                    activeCommand = followUp
                    continue@turnLoop
                }

                delay(1200)
                break@turnLoop
            }
        } finally {
            releaseScreenWakeLock()
            publishOverlayState(
                phase = AssistantOverlayPhase.HIDDEN,
                title = "Indra Assistant",
                commandText = "",
                tasks = emptyList(),
                replyPreview = ""
            )
            _partialSpeech.value = ""
            _audioRms.value = 0f
            stateMachine.setState(AIState.IDLE, "READY")
        }
    }

    private fun retryPromptForLang(langTag: String, attempt: Int): String {
        val lang = langTag.substringBefore('-').lowercase()
        return when (lang) {
            "hi" -> if (attempt == 1) "माफ़ कीजिए, मैं सुन नहीं पाया। कृपया दोबारा बोलिए।" else "अभी भी समझ नहीं आया। कृपया फिर से बोलिए।"
            "mr" -> if (attempt == 1) "माफ करा, मला ऐकू आलं नाही. कृपया पुन्हा बोला." else "अजूनही समजलं नाही. कृपया पुन्हा सांगा."
            "es" -> if (attempt == 1) "Disculpa, no te escuché bien. ¿Puedes repetirlo?" else "Sigo sin entenderlo. Por favor, dilo otra vez."
            "fr" -> if (attempt == 1) "Pardon, je n'ai pas bien entendu. Pouvez-vous répéter ?" else "Je n'ai toujours pas compris. Veuillez réessayer."
            "de" -> if (attempt == 1) "Entschuldigung, das habe ich nicht verstanden. Bitte wiederholen Sie." else "Ich konnte es immer noch nicht hören. Bitte noch einmal."
            else -> if (attempt == 1) "Sorry, I didn't catch that. Please say that again." else "I still didn't get that. Could you please repeat?"
        }
    }

    private fun closingReplyForLang(langTag: String): String {
        val lang = langTag.substringBefore('-').lowercase()
        return when (lang) {
            "hi" -> "ठीक है।"
            "mr" -> "ठीक आहे."
            "es" -> "Muy bien."
            "fr" -> "Très bien."
            "de" -> "Sehr wohl."
            else -> "Very well, sir."
        }
    }

    private fun isConversationDonePhrase(input: String): Boolean {
        val lower = input.lowercase().trim()
        return lower.matches(
            Regex("^(?:no|nope|nah|no\\s+thanks|no\\s+thank\\s+you|nothing|nothing\\s+else|that'?s\\s+all|that'?s\\s+it|all\\s+good|i'?m\\s+good|im\\s+good|done|stop|cancel|bye|goodbye|good\\s+night|nahi|nahin|kuch\\s+nahi|bas|theek\\s+hai|नहीं|कुछ\\s+नहीं|बस|धन्यवाद)$")
        )
    }

    private fun resolveRecognitionLanguageTag(): String {
        val pref = ollamaClient.getVoiceLanguageTag()
        if (pref.isNotBlank() && !pref.equals("auto", ignoreCase = true)) {
            return pref
        }
        val sysTag = Locale.getDefault().toLanguageTag()
        return if (sysTag.isNotBlank() && sysTag != "und") sysTag else "en-IN"
    }

    private fun applyRecognitionLanguageExtras(intent: Intent) {
        val pref = ollamaClient.getVoiceLanguageTag()
        val langTag = resolveRecognitionLanguageTag()
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, langTag)
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, langTag)
        if (pref.equals("auto", ignoreCase = true) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
            intent.putStringArrayListExtra(
                RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES,
                arrayListOf("en-IN", "mr-IN", "hi-IN")
            )
        }
    }

    // =========================================================================
    // ZERO-BEEP CONTINUOUS AUDIORECORD PASSIVE WAKE STANDBY
    // =========================================================================

    @SuppressLint("MissingPermission")
    private suspend fun awaitPassiveWakeViaAudioRecord(preferredSourceIndex: Int = 0): Pair<WakeHit?, Int> =
        withContext(Dispatchers.IO) {
            val voskRec = voskEngine.createWakeRecognizer()
            val recorder = openAudioRecord(preferredSourceIndex) ?: run {
                try { voskRec?.close() } catch (_: Exception) {}
                Log.e(TAG, "Unable to initialize AudioRecord on MIC / VOICE_RECOGNITION / DEFAULT")
                mainHandler.post { updateNotification("Indra • Microphone hardware unavailable") }
                delay(500)
                return@withContext null to ((preferredSourceIndex + 1) % 3)
            }

            val frameBuf = ShortArray(FRAME_SAMPLES)
            val preRollRing = ArrayDeque<ShortArray>(PRE_ROLL_FRAMES + 2)
            val rollingPcmRing = ArrayDeque<Pair<Long, ShortArray>>(1500) // ~30s rolling history for full multi-step command capture
            val capturedSamples = ArrayList<Short>(SAMPLE_RATE_HZ * 4)

            var smoothedRms = 0f
            var recentSpeechPeakRms = 0f
            var noiseFloor = 24f
            var calibratedFrames = 0
            var consecutiveZeroFrames = 0
            var consecutiveOnsetFrames = 0
            var capturing = false
            var silentFrames = 0
            var voicedFrames = 0
            var peakSample = 0
            var frameCounter = 0
            var voskWakeHit: WakeHit? = null
            var voskWakeFirstAtMs = 0L
            var consecutivePartialHits = 0
            var voskLastPartial = ""

            var inlineCaptureMode = false
            var inlineSentenceStartMs = 0L
            var inlineWakeTimeMs = 0L
            var postWakeVoicedFrames = 0
            var postWakeSilentFrames = 0

            suspend fun finishWakeOrInlineCommand(fallbackHit: WakeHit): WakeHit {
                if (fallbackHit.commandAfterWake.isNotBlank()) return fallbackHit
                if (postWakeVoicedFrames < 8) return fallbackHit

                val pcmSamples = ArrayList<Short>(SAMPLE_RATE_HZ * 12)
                for ((ts, frame) in rollingPcmRing) {
                    if (ts >= inlineSentenceStartMs) {
                        for (s in frame) pcmSamples.add(s)
                    }
                }
                if (pcmSamples.size < SAMPLE_RATE_HZ / 3) return fallbackHit

                val normalized = normalizeGainForStt(pcmSamples.toShortArray())
                val rawFull = when {
                    ollamaClient.hasCloudAudioStt() -> decodeUtterance(normalized, isWakeCheck = false)
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        SpeechRecognizer.isRecognitionAvailable(applicationContext) ->
                        decodeViaAndroidAudioSourcePipe(normalized).ifBlank { voskEngine.decodePcm(normalized) }
                    else -> voskEngine.decodePcm(normalized)
                }
                val inlineCmd = stripSingleSentenceWakePrefix(rawFull)
                Log.i(TAG, "One-sentence decode raw=\"$rawFull\" -> cmd=\"$inlineCmd\"")
                return WakeHit(commandAfterWake = inlineCmd)
            }

            try {
                recorder.startRecording()
                if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                    Log.w(TAG, "AudioRecord failed to enter RECORDSTATE_RECORDING")
                    return@withContext null to ((preferredSourceIndex + 1) % 3)
                }

                while (isRunning && isActive && !turnCancelled) {
                    if (manualTriggerRequested) {
                        manualTriggerRequested = false
                        return@withContext WakeHit(commandAfterWake = "") to preferredSourceIndex
                    }

                    val now = System.currentTimeMillis()
                    val read = recorder.read(frameBuf, 0, FRAME_SAMPLES)
                    if (read <= 0) {
                        delay(10)
                        continue
                    }

                    val metrics = analyzeFrame(frameBuf, read)
                    val frameRms = metrics.rms
                    val zcr = metrics.zeroCrossings

                    if (frameRms <= 0.01f) {
                        consecutiveZeroFrames++
                        if (consecutiveZeroFrames >= 25) {
                            Log.w(TAG, "Audio source index=$preferredSourceIndex returned silence/zeros; switching source")
                            return@withContext null to ((preferredSourceIndex + 1) % 3)
                        }
                    } else {
                        consecutiveZeroFrames = 0
                    }

                    recentSpeechPeakRms = max(frameRms, recentSpeechPeakRms * 0.94f)
                    val visual = ((frameRms - noiseFloor * 1.1f) / max(130f, noiseFloor * 5.0f)).coerceIn(0f, 1f)
                    smoothedRms = smoothedRms * 0.40f + visual * 0.60f
                    _audioRms.value = smoothedRms

                    val copy = frameBuf.copyOf(read)
                    frameCounter++
                    if (rollingPcmRing.size >= 1500) rollingPcmRing.removeFirst()
                    rollingPcmRing.addLast(now to copy)

                    if (inlineCaptureMode) {
                        val voiceThreshold = max(68f, noiseFloor * 2.35f)
                        val speechZcr = zcr in 2..(read * 4 / 5)
                        if (frameRms >= voiceThreshold && speechZcr) {
                            postWakeVoicedFrames++
                            postWakeSilentFrames = 0
                            if (postWakeVoicedFrames == 8) {
                                // Show overlay quickly when user clearly continues speaking inline command
                                stateMachine.setState(AIState.LISTENING, "INLINE COMMAND")
                                mainHandler.post {
                                    wakeDisplayAndShowLockOverlayIfNeeded()
                                    publishOverlayState(
                                        phase = AssistantOverlayPhase.LISTENING,
                                        title = "Indra Listening",
                                        commandText = "Hearing your command...",
                                        tasks = emptyList(),
                                        replyPreview = ""
                                    )
                                }
                            }
                        } else {
                            postWakeSilentFrames++
                        }

                        // Wake-only exits quickly (~240ms); inline long commands allow natural ~2.2s thinking pauses up to 26s total
                        val doneWakeOnly = postWakeVoicedFrames < 8 && postWakeSilentFrames >= 12
                        val doneInlineSentence = postWakeVoicedFrames >= 8 && postWakeSilentFrames >= 110
                        val reachedInlineMax = (now - inlineWakeTimeMs) >= 26000L
                        if (doneWakeOnly || doneInlineSentence || reachedInlineMax) {
                            return@withContext finishWakeOrInlineCommand(voskWakeHit ?: WakeHit("")) to preferredSourceIndex
                        }
                        continue
                    }

                    // Stream continuously through strict two-word Vosk grammar recognizer (0ms clipping, 0 beeps)
                    val minWakeEnergy = max(48f, noiseFloor * 1.65f)
                    if (voskRec != null) {
                        val utteranceEnded = try {
                            voskRec.acceptWaveForm(copy, copy.size)
                        } catch (_: Exception) {
                            false
                        }
                        if (utteranceEnded) {
                            val finalText = voskEngine.extractText(try { voskRec.result } catch (_: Exception) { "" })
                            if (finalText.isNotBlank()) {
                                Log.i(TAG, "Vosk standby heard: \"$finalText\" (peakRms=${recentSpeechPeakRms.toInt()})")
                                val hit = findWakeHit(listOf(finalText))
                                if (hit != null && recentSpeechPeakRms >= minWakeEnergy) {
                                    voskWakeHit = hit
                                    inlineCaptureMode = true
                                    inlineWakeTimeMs = now
                                    inlineSentenceStartMs = (if (voskWakeFirstAtMs > 0L) voskWakeFirstAtMs else now - 900L) - 250L
                                    postWakeVoicedFrames = 0
                                    postWakeSilentFrames = 0
                                    continue
                                }
                                mainHandler.post {
                                    if (isRunning) updateNotification("Indra • Heard \"${finalText.take(28)}\"")
                                }
                            }
                            voskWakeHit = null
                            voskWakeFirstAtMs = 0L
                            consecutivePartialHits = 0
                            voskLastPartial = ""
                        } else if (frameCounter % 5 == 0) {
                            val partial = voskEngine.extractPartial(try { voskRec.partialResult } catch (_: Exception) { "" })
                            if (partial != voskLastPartial) {
                                voskLastPartial = partial
                                if (partial.isNotBlank()) {
                                    Log.i(TAG, "Vosk wake partial: \"$partial\"")
                                }
                            }
                            val pHit = if (partial.isNotBlank()) findWakeHit(listOf(partial)) else null
                            if (pHit != null && recentSpeechPeakRms >= minWakeEnergy) {
                                consecutivePartialHits++
                                if (voskWakeFirstAtMs == 0L) voskWakeFirstAtMs = now
                                voskWakeHit = pHit
                                if (consecutivePartialHits >= 2 && (now - voskWakeFirstAtMs) >= 180L) {
                                    Log.i(TAG, "Vosk stable wake partial: \"$partial\"")
                                    inlineCaptureMode = true
                                    inlineWakeTimeMs = now
                                    inlineSentenceStartMs = voskWakeFirstAtMs - 900L
                                    postWakeVoicedFrames = 0
                                    postWakeSilentFrames = 0
                                    continue
                                }
                            } else {
                                // Hypothesis drifted away from wake word -> clear so phantom partials never trigger
                                voskWakeHit = null
                                voskWakeFirstAtMs = 0L
                                consecutivePartialHits = 0
                            }
                        }
                    }

                    if (calibratedFrames < 12) {
                        noiseFloor = if (calibratedFrames == 0) {
                            frameRms.coerceIn(8f, 450f)
                        } else {
                            (noiseFloor * 0.78f + frameRms * 0.22f).coerceIn(8f, 450f)
                        }
                        calibratedFrames++
                        pushPreRoll(preRollRing, copy)
                        continue
                    }

                    val triggerThreshold = max(58f, noiseFloor * 2.1f)
                    val speechZcrValid = zcr in 2..(read * 4 / 5)

                    if (!capturing) {
                        pushPreRoll(preRollRing, copy)
                        if (frameRms >= triggerThreshold && speechZcrValid) {
                            consecutiveOnsetFrames++
                            if (consecutiveOnsetFrames >= 2) {
                                capturedSamples.clear()
                                peakSample = 0
                                for (pre in preRollRing) {
                                    for (s in pre) {
                                        capturedSamples.add(s)
                                        val a = abs(s.toInt())
                                        if (a > peakSample) peakSample = a
                                    }
                                }
                                capturing = true
                                voicedFrames = 2
                                silentFrames = 0
                            }
                        } else {
                            consecutiveOnsetFrames = 0
                            if (frameRms < triggerThreshold * 0.85f) {
                                noiseFloor = (noiseFloor * 0.96f + frameRms * 0.04f).coerceIn(8f, 450f)
                            }
                        }
                    } else {
                        for (s in copy) {
                            capturedSamples.add(s)
                            val a = abs(s.toInt())
                            if (a > peakSample) peakSample = a
                        }

                        val sustainThreshold = max(40f, noiseFloor * 1.45f)
                        if (frameRms >= sustainThreshold && speechZcrValid) {
                            voicedFrames++
                            silentFrames = 0
                        } else {
                            silentFrames++
                        }

                        val postPreRollSamples = capturedSamples.size - (preRollRing.size * FRAME_SAMPLES)
                        val reachedEndPause = silentFrames >= 22
                        val reachedMaxWakeLength = postPreRollSamples >= SAMPLE_RATE_HZ * 3

                        if (reachedEndPause || reachedMaxWakeLength) {
                            capturing = false
                            consecutiveOnsetFrames = 0

                            if (ollamaClient.hasCloudAudioStt() && voicedFrames >= 4 && peakSample >= 110 && isRunning) {
                                val pcm = normalizeGainForStt(capturedSamples.toShortArray())
                                val cloudText = decodeUtterance(pcm, isWakeCheck = true)
                                Log.i(TAG, "Cloud standby STT=\"$cloudText\" debug=${ollamaClient.lastSttDebugInfo}")
                                if (cloudText.isNotBlank()) {
                                    val hit = findWakeHit(listOf(cloudText))
                                    if (hit != null) {
                                        return@withContext hit to preferredSourceIndex
                                    }
                                    mainHandler.post {
                                        if (isRunning) updateNotification("Indra • Heard \"${cloudText.take(28)}\"")
                                    }
                                }
                            }
                            preRollRing.clear()
                            capturedSamples.clear()
                        }
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "AudioRecord standby error: ${e.message}", e)
            } finally {
                try { voskRec?.close() } catch (_: Exception) {}
                try {
                    if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                        recorder.stop()
                    }
                } catch (_: Exception) {
                }
                try {
                    recorder.release()
                } catch (_: Exception) {
                }
            }
            null to preferredSourceIndex
        }

    // =========================================================================
    // ACTIVE COMMAND CAPTURE (CLOUD WAV -> GOOGLE SPEECH RECOGNIZER -> VOSK)
    // =========================================================================

    private sealed class GoogleCmdResult {
        data class Text(val value: String) : GoogleCmdResult()
        object NoSpeech : GoogleCmdResult()
        data class Error(val code: Int, val elapsedMs: Long) : GoogleCmdResult()
    }

    private fun isLikelyTruncatedCommand(text: String): Boolean {
        val clean = text.lowercase().trim()
        if (clean.isBlank()) return false
        return clean.matches(
            Regex(".*\\b(and|then|than|after|after\\s+that|also|to|for|from|on|in|into|via|using|open|search|find|press|click|tap|scrape|extract|make|create|generate|send|share|go|put)$")
        )
    }

    @SuppressLint("MissingPermission")
    private suspend fun captureAndTranscribeCommand(isFollowUp: Boolean = false): String = withContext(Dispatchers.IO) {
        // When no Cloud WAV STT key (Gemini/Groq/OpenAI) is configured, prefer Android Google
        // SpeechRecognizer for full-sentence accuracy, with pause-tolerant timeouts and auto-continuation.
        if (!ollamaClient.hasCloudAudioStt() && SpeechRecognizer.isRecognitionAvailable(applicationContext)) {
            val googleTimeout = if (isFollowUp) 12_000L else 26_000L
            val silenceMs = if (isFollowUp) 1800L else 3000L
            when (val res = listenGoogleCommandOnce(googleTimeout, completeSilenceMs = silenceMs)) {
                is GoogleCmdResult.Text -> {
                    var combined = res.value
                    if (!isFollowUp && isLikelyTruncatedCommand(combined) && isRunning && !turnCancelled) {
                        Log.i(TAG, "Command seems mid-sentence (\"$combined\"); continuing listening...")
                        mainHandler.post {
                            if (isRunning && !turnCancelled) {
                                publishOverlayState(
                                    phase = AssistantOverlayPhase.LISTENING,
                                    title = "Listening for rest of command...",
                                    commandText = "$combined ...",
                                    tasks = emptyList(),
                                    replyPreview = ""
                                )
                            }
                        }
                        when (val tail = listenGoogleCommandOnce(11_000L, completeSilenceMs = 2600L)) {
                            is GoogleCmdResult.Text -> {
                                if (tail.value.isNotBlank()) {
                                    combined = "$combined ${tail.value}".trim()
                                }
                            }
                            else -> {}
                        }
                    }
                    Log.i(TAG, "Google STT command: \"$combined\"")
                    return@withContext combined
                }
                is GoogleCmdResult.NoSpeech -> return@withContext ""
                is GoogleCmdResult.Error -> {
                    if (!isRunning || turnCancelled) return@withContext ""
                    if (res.code == SpeechRecognizer.ERROR_NO_MATCH && res.elapsedMs >= 3500L) {
                        return@withContext ""
                    }
                    Log.w(TAG, "Google STT error=${res.code} (${res.elapsedMs}ms); falling back to AudioRecord STT")
                    delay(120)
                    if (!isRunning || turnCancelled) return@withContext ""
                }
            }
        }

        captureCommandViaAudioRecord(isFollowUp = isFollowUp)
    }

    @SuppressLint("MissingPermission")
    private suspend fun captureCommandViaAudioRecord(isFollowUp: Boolean = false): String = withContext(Dispatchers.IO) {
        val cmdRec = voskEngine.createRecognizer()
        val canRecordOffline = cmdRec != null ||
            ollamaClient.hasCloudAudioStt() ||
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

        if (!canRecordOffline) {
            return@withContext listenLegacySpeechRecognizerForCommand(if (isFollowUp) 11_000L else 22_000L)
        }

        val recorder = openAudioRecord(0) ?: run {
            try { cmdRec?.close() } catch (_: Exception) {}
            return@withContext ""
        }
        val frameBuf = ShortArray(FRAME_SAMPLES)
        val preRollRing = ArrayDeque<ShortArray>(32)
        val commandSamples = ArrayList<Short>(SAMPLE_RATE_HZ * if (isFollowUp) 12 else 28)
        val voskTranscriptParts = mutableListOf<String>()

        var smoothedRms = 0f
        var noiseFloor = 24f
        var calibratedFrames = 0
        var speechStarted = false
        var voskHeardVoice = false
        var consecutiveOnset = 0
        var silentFrames = 0
        var voicedFrames = 0
        var peakSample = 0
        var frameCount = 0
        var lastLivePartial = ""
        val startTimeMs = System.currentTimeMillis()
        var speechStartTimeMs = 0L
        val maxActiveSpeechMs = if (isFollowUp) 14_000L else 28_000L
        val maxTrailingSilentFrames = if (isFollowUp) 80 else 125 // ~2.5s pause tolerance for multi-step commands

        try {
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                return@withContext ""
            }

            while (isRunning && isActive && !turnCancelled) {
                val now = System.currentTimeMillis()
                if (!speechStarted && !voskHeardVoice && (now - startTimeMs) >= 9000L) {
                    break
                }
                if ((speechStarted || voskHeardVoice) && speechStartTimeMs > 0L && (now - speechStartTimeMs) >= maxActiveSpeechMs) {
                    break
                }

                val read = recorder.read(frameBuf, 0, FRAME_SAMPLES)
                if (read <= 0) {
                    delay(10)
                    continue
                }

                val metrics = analyzeFrame(frameBuf, read)
                val frameRms = metrics.rms
                val zcr = metrics.zeroCrossings
                val visual = ((frameRms - noiseFloor * 1.1f) / max(130f, noiseFloor * 5.0f)).coerceIn(0f, 1f)
                smoothedRms = smoothedRms * 0.40f + visual * 0.60f
                _audioRms.value = smoothedRms
                if (_overlayPhase.value != AssistantOverlayPhase.HIDDEN) {
                    mainHandler.post { overlayController?.updateRms(smoothedRms) }
                }

                val copy = frameBuf.copyOf(read)
                frameCount++

                if (cmdRec != null) {
                    val endUtt = try { cmdRec.acceptWaveForm(copy, copy.size) } catch (_: Exception) { false }
                    if (endUtt) {
                        val txt = voskEngine.extractText(try { cmdRec.result } catch (_: Exception) { "" })
                        if (txt.isNotBlank()) voskTranscriptParts.add(txt)
                    } else if (frameCount % 5 == 0) {
                        val partial = cleanCommandText(
                            voskEngine.extractPartial(try { cmdRec.partialResult } catch (_: Exception) { "" })
                        )
                        if (partial.isNotBlank() && partial != lastLivePartial) {
                            lastLivePartial = partial
                            voskHeardVoice = true
                            if (speechStartTimeMs == 0L) speechStartTimeMs = now
                            _partialSpeech.value = partial
                            mainHandler.post {
                                if (isRunning && !turnCancelled) {
                                    publishOverlayState(
                                        phase = AssistantOverlayPhase.LISTENING,
                                        title = "Indra Listening",
                                        commandText = partial,
                                        tasks = emptyList(),
                                        replyPreview = ""
                                    )
                                }
                            }
                        }
                    }
                }

                // Only calibrate quiet background frames; never absorb immediate speech into noiseFloor
                if (calibratedFrames < 10) {
                    if (frameRms < 120f) {
                        noiseFloor = if (calibratedFrames == 0) {
                            frameRms.coerceIn(8f, 95f)
                        } else {
                            (noiseFloor * 0.78f + frameRms * 0.22f).coerceIn(8f, 95f)
                        }
                    }
                    calibratedFrames++
                }

                val triggerThreshold = max(36f, noiseFloor * 1.75f)
                val speechZcrValid = zcr in 2..(read * 4 / 5)

                if (!speechStarted) {
                    pushPreRoll(preRollRing, copy, maxFrames = 30)
                    if (frameRms >= triggerThreshold && speechZcrValid) {
                        consecutiveOnset++
                        if (consecutiveOnset >= 2) {
                            speechStarted = true
                            speechStartTimeMs = now
                            voicedFrames = 2
                            silentFrames = 0
                            commandSamples.clear()
                            peakSample = 0
                            for (pre in preRollRing) {
                                for (s in pre) {
                                    commandSamples.add(s)
                                    val a = abs(s.toInt())
                                    if (a > peakSample) peakSample = a
                                }
                            }
                            mainHandler.post {
                                if (isRunning && !turnCancelled) {
                                    publishOverlayState(
                                        phase = AssistantOverlayPhase.LISTENING,
                                        title = "Indra Listening",
                                        commandText = lastLivePartial.ifBlank { "Hearing your command..." },
                                        tasks = emptyList(),
                                        replyPreview = ""
                                    )
                                }
                            }
                        }
                    } else {
                        consecutiveOnset = 0
                        if (frameRms < triggerThreshold * 0.85f && frameRms < 120f) {
                            noiseFloor = (noiseFloor * 0.95f + frameRms * 0.05f).coerceIn(8f, 95f)
                        }
                    }
                } else {
                    for (s in copy) {
                        commandSamples.add(s)
                        val a = abs(s.toInt())
                        if (a > peakSample) peakSample = a
                    }

                    val sustainThreshold = max(28f, noiseFloor * 1.40f)
                    if (frameRms >= sustainThreshold && speechZcrValid) {
                        voicedFrames++
                        silentFrames = 0
                    } else {
                        silentFrames++
                    }

                    if (silentFrames >= maxTrailingSilentFrames) {
                        break
                    }
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Command AudioRecord error: ${e.message}", e)
        } finally {
            try {
                if (cmdRec != null) {
                    val tail = voskEngine.extractText(try { cmdRec.finalResult } catch (_: Exception) { "" })
                    if (tail.isNotBlank()) voskTranscriptParts.add(tail)
                    cmdRec.close()
                }
            } catch (_: Exception) {
            }
            try {
                if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    recorder.stop()
                }
            } catch (_: Exception) {
            }
            try {
                recorder.release()
            } catch (_: Exception) {
            }
        }

        val voskFull = (voskTranscriptParts + listOf(lastLivePartial))
            .firstOrNull { it.isNotBlank() }
            ?.let {
                if (voskTranscriptParts.isNotEmpty()) voskTranscriptParts.joinToString(" ").trim()
                else it
            }.orEmpty()

        if ((!speechStarted && voskFull.isBlank()) || !isRunning || turnCancelled) {
            return@withContext ""
        }

        val normalizedPcm = if (commandSamples.isNotEmpty()) {
            normalizeGainForStt(commandSamples.toShortArray())
        } else {
            ShortArray(0)
        }

        if (normalizedPcm.isNotEmpty() && !turnCancelled) {
            if (ollamaClient.hasCloudAudioStt()) {
                withContext(Dispatchers.Main) {
                    publishOverlayState(
                        phase = AssistantOverlayPhase.THINKING,
                        title = "Understanding Command",
                        commandText = voskFull.ifBlank { "Processing voice..." },
                        tasks = emptyList(),
                        replyPreview = ""
                    )
                }
                val cloudText = decodeUtterance(normalizedPcm, isWakeCheck = false)
                if (cloudText.isNotBlank()) return@withContext cleanCommandText(cloudText)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                SpeechRecognizer.isRecognitionAvailable(applicationContext)
            ) {
                val pipeText = decodeViaAndroidAudioSourcePipe(normalizedPcm)
                if (pipeText.isNotBlank()) return@withContext cleanCommandText(pipeText)
            }
        }

        val prefLang = ollamaClient.getVoiceLanguageTag()
        val allowEnglishVosk = prefLang.equals("auto", ignoreCase = true) || prefLang.startsWith("en", ignoreCase = true)
        if (!allowEnglishVosk) {
            return@withContext ""
        }

        // Re-decode gain-normalized PCM through Vosk only when English/Auto fallback is allowed
        val normalizedVosk = if (normalizedPcm.isNotEmpty() && voicedFrames >= 4 && peakSample >= 80) {
            voskEngine.decodePcm(normalizedPcm)
        } else {
            ""
        }
        val bestVosk = if (normalizedVosk.length >= voskFull.length) normalizedVosk else voskFull
        cleanCommandText(bestVosk)
    }

    private suspend fun listenGoogleCommandOnce(
        timeoutMs: Long,
        completeSilenceMs: Long = 3000L
    ): GoogleCmdResult {
        if (!SpeechRecognizer.isRecognitionAvailable(applicationContext)) {
            return GoogleCmdResult.Error(-1, 0L)
        }
        val deferred = CompletableDeferred<GoogleCmdResult>()
        val startedAt = System.currentTimeMillis()
        var latestPartial = ""
        var recognizer: SpeechRecognizer? = null

        withContext(Dispatchers.Main) {
            if (!isRunning || turnCancelled) {
                deferred.complete(GoogleCmdResult.NoSpeech)
                return@withContext
            }
            try {
                val rec = SpeechRecognizer.createSpeechRecognizer(applicationContext)
                recognizer = rec
                activeGoogleRecognizer = rec
                rec.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        if (!isRunning || turnCancelled) rec.cancel()
                    }
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {
                        val rms = ((rmsdB + 2f) / 10f).coerceIn(0f, 1f)
                        _audioRms.value = rms
                        if (_overlayPhase.value != AssistantOverlayPhase.HIDDEN) {
                            overlayController?.updateRms(rms)
                        }
                    }
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {}
                    override fun onPartialResults(partialResults: Bundle?) {
                        val p = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()?.trim().orEmpty()
                        if (p.isNotBlank() && isRunning && !turnCancelled) {
                            latestPartial = cleanCommandText(p)
                            _partialSpeech.value = latestPartial
                            publishOverlayState(
                                phase = AssistantOverlayPhase.LISTENING,
                                title = "Indra Listening",
                                commandText = latestPartial,
                                tasks = emptyList(),
                                replyPreview = ""
                            )
                        }
                    }
                    override fun onResults(results: Bundle?) {
                        val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                        val best = list.firstOrNull { it.isNotBlank() } ?: latestPartial
                        val cleaned = cleanCommandText(best)
                        if (deferred.isActive) {
                            deferred.complete(
                                if (cleaned.isNotBlank()) GoogleCmdResult.Text(cleaned)
                                else GoogleCmdResult.NoSpeech
                            )
                        }
                    }
                    override fun onError(error: Int) {
                        val elapsed = System.currentTimeMillis() - startedAt
                        if (deferred.isActive) {
                            if (latestPartial.isNotBlank()) {
                                deferred.complete(GoogleCmdResult.Text(latestPartial))
                            } else if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                                deferred.complete(GoogleCmdResult.NoSpeech)
                            } else {
                                deferred.complete(GoogleCmdResult.Error(error, elapsed))
                            }
                        }
                    }
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })

                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    applyRecognitionLanguageExtras(this)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, completeSilenceMs)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, (completeSilenceMs - 500L).coerceAtLeast(1500L))
                }
                rec.startListening(intent)
            } catch (e: Exception) {
                Log.w(TAG, "Google SpeechRecognizer start failed: ${e.message}")
                if (deferred.isActive) {
                    deferred.complete(GoogleCmdResult.Error(-2, System.currentTimeMillis() - startedAt))
                }
            }
        }

        val outcome = try {
            withTimeoutOrNull(timeoutMs) { deferred.await() }
                ?: if (latestPartial.isNotBlank()) GoogleCmdResult.Text(latestPartial) else GoogleCmdResult.NoSpeech
        } finally {
            withContext(NonCancellable + Dispatchers.Main) {
                try {
                    recognizer?.setRecognitionListener(null)
                    if (!deferred.isCompleted) {
                        recognizer?.cancel()
                    }
                    recognizer?.destroy()
                } catch (_: Exception) {
                }
                if (activeGoogleRecognizer === recognizer) {
                    activeGoogleRecognizer = null
                }
                recognizer = null
            }
        }
        return outcome
    }

    // =========================================================================
    // AUDIO DECODING (CLOUD WAV STT -> VOSK OFFLINE -> ANDROID 13+ PIPE)
    // =========================================================================

    private suspend fun decodeUtterance(pcm: ShortArray, isWakeCheck: Boolean): String {
        if (pcm.isEmpty()) return ""
        val wav = encodePcm16ToWav(pcm, SAMPLE_RATE_HZ)

        if (ollamaClient.hasCloudAudioStt()) {
            val cloudText = ollamaClient.transcribeSpeechWav(wav, isWakeCheck = isWakeCheck)
            if (cloudText != null) return cloudText
        }

        if (isWakeCheck) {
            val wakeOffline = voskEngine.decodePcm(pcm)
            if (wakeOffline.isNotBlank()) return wakeOffline
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            SpeechRecognizer.isRecognitionAvailable(applicationContext)
        ) {
            val pipeText = decodeViaAndroidAudioSourcePipe(pcm)
            if (pipeText.isNotBlank()) return pipeText
        }

        val prefLang = ollamaClient.getVoiceLanguageTag()
        if (isWakeCheck || prefLang.equals("auto", ignoreCase = true) || prefLang.startsWith("en", ignoreCase = true)) {
            val offlineText = voskEngine.decodePcm(pcm)
            if (offlineText.isNotBlank()) return offlineText
        }

        if (isWakeCheck &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            SpeechRecognizer.isRecognitionAvailable(applicationContext)
        ) {
            return decodeViaAndroidAudioSourcePipe(pcm)
        }

        return ""
    }

    private suspend fun decodeViaAndroidAudioSourcePipe(pcm: ShortArray): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return ""
        return withTimeoutOrNull(4500L) {
            val pipe = try {
                ParcelFileDescriptor.createPipe()
            } catch (e: Exception) {
                Log.w(TAG, "createPipe failed: ${e.message}")
                return@withTimeoutOrNull ""
            }
            val readEnd = pipe[0]
            val writeEnd = pipe[1]
            val pcmBytes = shortsToLittleEndianBytes(pcm)
            val resultDeferred = CompletableDeferred<String>()

            // Stream buffered PCM bytes into write pipe on IO dispatcher
            val writerJob = serviceScope.launch(Dispatchers.IO) {
                try {
                    ParcelFileDescriptor.AutoCloseOutputStream(writeEnd).use { out ->
                        var offset = 0
                        val chunk = 4096
                        while (offset < pcmBytes.size && isActive) {
                            val len = min(chunk, pcmBytes.size - offset)
                            out.write(pcmBytes, offset, len)
                            offset += len
                        }
                        out.flush()
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Audio pipe write failed: ${e.message}")
                }
            }

            withContext(Dispatchers.Main) {
                try {
                    val rec = ensureFallbackRecognizer()
                    if (rec == null) {
                        resultDeferred.complete("")
                        return@withContext
                    }
                    rec.setRecognitionListener(object : RecognitionListener {
                        override fun onReadyForSpeech(params: Bundle?) {}
                        override fun onBeginningOfSpeech() {}
                        override fun onRmsChanged(rmsdB: Float) {}
                        override fun onBufferReceived(buffer: ByteArray?) {}
                        override fun onEndOfSpeech() {}
                        override fun onPartialResults(partialResults: Bundle?) {}
                        override fun onEvent(eventType: Int, params: Bundle?) {}
                        override fun onResults(results: Bundle?) {
                            val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                            val best = if (list.isEmpty()) "" else list.firstOrNull { findWakeHit(listOf(it)) != null } ?: list.first()
                            if (resultDeferred.isActive) resultDeferred.complete(best)
                        }
                        override fun onError(error: Int) {
                            if (resultDeferred.isActive) resultDeferred.complete("")
                        }
                    })

                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        applyRecognitionLanguageExtras(this)
                        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, readEnd)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE_HZ)
                    }
                    rec.startListening(intent)
                } catch (e: Exception) {
                    Log.w(TAG, "EXTRA_AUDIO_SOURCE failed: ${e.message}")
                    if (resultDeferred.isActive) resultDeferred.complete("")
                }
            }

            val text = resultDeferred.await()
            writerJob.cancel()
            try { readEnd.close() } catch (_: Exception) {}
            text
        } ?: ""
    }

    private suspend fun listenLegacySpeechRecognizerForCommand(timeoutMs: Long): String {
        if (!SpeechRecognizer.isRecognitionAvailable(applicationContext)) return ""
        val deferred = CompletableDeferred<String>()
        var latestPartial = ""
        withContext(Dispatchers.Main) {
            val rec = ensureFallbackRecognizer()
            if (rec == null) {
                deferred.complete("")
                return@withContext
            }
            rec.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {
                    _audioRms.value = ((rmsdB + 2f) / 10f).coerceIn(0f, 1f)
                }
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {
                    val p = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                    if (p.isNotBlank()) {
                        latestPartial = cleanCommandText(p)
                        _partialSpeech.value = latestPartial
                        publishOverlayState(
                            phase = AssistantOverlayPhase.LISTENING,
                            title = "Indra Listening",
                            commandText = latestPartial
                        )
                    }
                }
                override fun onResults(results: Bundle?) {
                    val f = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim() ?: latestPartial
                    if (deferred.isActive) deferred.complete(cleanCommandText(f))
                }
                override fun onError(error: Int) {
                    if (deferred.isActive) deferred.complete(latestPartial)
                }
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                applyRecognitionLanguageExtras(this)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
            }
            rec.startListening(intent)
        }
        return withTimeoutOrNull(timeoutMs) { deferred.await() } ?: latestPartial
    }

    private fun ensureFallbackRecognizer(): SpeechRecognizer? {
        fallbackRecognizer?.let { return it }
        return try {
            SpeechRecognizer.createSpeechRecognizer(applicationContext).also { fallbackRecognizer = it }
        } catch (_: Exception) {
            null
        }
    }

    private fun destroyFallbackRecognizer() {
        mainHandler.post {
            try {
                fallbackRecognizer?.setRecognitionListener(null)
                fallbackRecognizer?.cancel()
                fallbackRecognizer?.destroy()
            } catch (_: Exception) {
            }
            fallbackRecognizer = null
        }
    }

    // =========================================================================
    // AUDIORECORD HELPERS & PCM/WAV DSP
    // =========================================================================

    @SuppressLint("MissingPermission")
    private fun openAudioRecord(preferredSourceIndex: Int = 0): AudioRecord? {
        val minBytes = AudioRecord.getMinBufferSize(
            SAMPLE_RATE_HZ,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(SAMPLE_RATE_HZ)
        val bufferBytes = max(minBytes * 2, FRAME_SAMPLES * 2 * 16)

        val baseSources = intArrayOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.DEFAULT
        )
        for (offset in baseSources.indices) {
            val src = baseSources[(preferredSourceIndex + offset) % baseSources.size]
            try {
                val ar = AudioRecord(
                    src,
                    SAMPLE_RATE_HZ,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferBytes
                )
                if (ar.state == AudioRecord.STATE_INITIALIZED) {
                    return ar
                }
                ar.release()
            } catch (e: Exception) {
                Log.w(TAG, "AudioRecord source=$src failed: ${e.message}")
            }
        }
        return null
    }

    private data class FrameMetrics(val rms: Float, val zeroCrossings: Int)

    private fun analyzeFrame(samples: ShortArray, count: Int): FrameMetrics {
        if (count <= 0) return FrameMetrics(0f, 0)
        var sumSq = 0.0
        var zcr = 0
        var prevNonNeg = samples[0] >= 0
        for (i in 0 until count) {
            val s = samples[i]
            val d = s.toDouble()
            sumSq += d * d
            val curNonNeg = s >= 0
            if (curNonNeg != prevNonNeg) {
                zcr++
                prevNonNeg = curNonNeg
            }
        }
        return FrameMetrics(sqrt(sumSq / count).toFloat(), zcr)
    }

    private fun pushPreRoll(
        ring: ArrayDeque<ShortArray>,
        frame: ShortArray,
        maxFrames: Int = PRE_ROLL_FRAMES
    ) {
        if (ring.size >= maxFrames) {
            ring.removeFirst()
        }
        ring.addLast(frame)
    }

    private fun normalizeGainForStt(samples: ShortArray): ShortArray {
        var peak = 0
        for (s in samples) {
            val a = abs(s.toInt())
            if (a > peak) peak = a
        }
        if (peak !in 40..14000) return samples
        val gain = (20000f / peak.toFloat()).coerceAtMost(32.0f)
        val out = ShortArray(samples.size)
        for (i in samples.indices) {
            val scaled = (samples[i] * gain).toInt()
            out[i] = scaled.coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
        }
        return out
    }

    private fun shortsToLittleEndianBytes(samples: ShortArray): ByteArray {
        val bytes = ByteArray(samples.size * 2)
        var bi = 0
        for (s in samples) {
            val v = s.toInt()
            bytes[bi++] = (v and 0xFF).toByte()
            bytes[bi++] = ((v ushr 8) and 0xFF).toByte()
        }
        return bytes
    }

    private fun encodePcm16ToWav(samples: ShortArray, sampleRate: Int): ByteArray {
        val dataSize = samples.size * 2
        val byteRate = sampleRate * 2
        val out = ByteArrayOutputStream(44 + dataSize)

        fun writeStr(s: String) {
            out.write(s.toByteArray(Charsets.US_ASCII))
        }

        fun writeIntLE(v: Int) {
            out.write(v and 0xFF)
            out.write((v ushr 8) and 0xFF)
            out.write((v ushr 16) and 0xFF)
            out.write((v ushr 24) and 0xFF)
        }

        fun writeShortLE(v: Int) {
            out.write(v and 0xFF)
            out.write((v ushr 8) and 0xFF)
        }

        writeStr("RIFF")
        writeIntLE(36 + dataSize)
        writeStr("WAVE")
        writeStr("fmt ")
        writeIntLE(16)
        writeShortLE(1) // PCM
        writeShortLE(1) // Mono
        writeIntLE(sampleRate)
        writeIntLE(byteRate)
        writeShortLE(2) // Block align
        writeShortLE(16) // Bits per sample
        writeStr("data")
        writeIntLE(dataSize)
        out.write(shortsToLittleEndianBytes(samples))
        return out.toByteArray()
    }

    // =========================================================================
    // WAKE PHRASE & COMMAND TEXT NORMALIZATION
    // =========================================================================

    private fun findWakeHit(candidates: List<String>): WakeHit? {
        for (raw in candidates) {
            val normalized = raw.lowercase()
                .replace(Regex("[^a-z0-9\\s']"), " ")
                .replace(Regex("\\s+"), " ")
                .trim()
            if (normalized.isBlank()) continue
            for (wake in WAKE_WORDS_BY_LEN) {
                val match = Regex("(?:^|\\s)${Regex.escape(wake)}(?:$|\\s)(.*)").find(normalized)
                if (match != null) {
                    val afterNorm = match.groupValues.getOrElse(1) { "" }.trim()
                    val wakeTokens = wake.replace(" ", "[\\s,.:;!?'-]+")
                    val origMatch = Regex("(?i)(?:^|.*?\\b)$wakeTokens\\b[\\s,.:;!?'-]*(.*)$").find(raw.trim())
                    val afterOrig = origMatch?.groupValues?.getOrElse(1) { "" }?.trim()
                    val command = if (!afterOrig.isNullOrBlank()) afterOrig else afterNorm
                    return WakeHit(commandAfterWake = command)
                }
            }
        }
        return null
    }

    private fun cleanCommandText(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isBlank()) return ""
        val hit = findWakeHit(listOf(trimmed))
        if (hit != null && trimmed.lowercase().startsWithAnyWakePrefix()) {
            return hit.commandAfterWake.trim()
        }
        return trimmed
    }

    /** Strips full or fuzzy leading wake tokens from an un-segmented single-sentence utterance. */
    private fun stripSingleSentenceWakePrefix(raw: String): String {
        val trimRaw = raw.trim()
        if (trimRaw.isBlank()) return ""
        val cleaned = cleanCommandText(trimRaw)
        val matchedWakePrefix = cleaned != trimRaw
        if (matchedWakePrefix) {
            return if (cleaned.length >= 3) cleaned else ""
        }
        val fuzzyPrefix = Regex(
            "(?i)^(?:(?:hey|hi|hii|heyy|high|hello|ok|okay|he|a)\\s+)?" +
                "(?:ind[ia]r?a?|indr+a|in\\s+draw|intra|sut+ra|sootra|suthra|supra|suter|neural|bro)\\b[\\s,.:;!?'-]*"
        )
        val stripped = trimRaw.replaceFirst(fuzzyPrefix, "").trim()
        val hadFuzzyWake = stripped != trimRaw
        // Without an explicit wake prefix in the decoded buffer, reject stray 1-word room noise like "right"
        if (!hadFuzzyWake && !stripped.contains(' ')) {
            return ""
        }
        return if (stripped.length >= 4) stripped else ""
    }

    private fun String.startsWithAnyWakePrefix(): Boolean {
        val norm = lowercase().replace(Regex("[^a-z0-9\\s']"), " ").replace(Regex("\\s+"), " ").trim()
        return WAKE_WORDS_BY_LEN.any { wake ->
            norm == wake || norm.startsWith("$wake ")
        }
    }

    // =========================================================================
    // OVERLAY SYNCHRONIZATION
    // =========================================================================

    private fun publishOverlayState(
        phase: AssistantOverlayPhase,
        title: String = _overlayTitle.value,
        commandText: String = _overlayCommand.value,
        tasks: List<AssistantTaskStep> = _overlayTasks.value,
        replyPreview: String = _overlayReply.value
    ) {
        _overlayPhase.value = phase
        _overlayTitle.value = title
        _overlayCommand.value = commandText
        _overlayTasks.value = tasks
        _overlayReply.value = replyPreview
        syncSystemOverlay(phase, title, commandText, tasks, replyPreview)
    }

    private fun syncSystemOverlay(
        phase: AssistantOverlayPhase,
        title: String,
        commandText: String,
        tasks: List<AssistantTaskStep>,
        replyPreview: String
    ) {
        val controller = overlayController ?: return
        if (phase == AssistantOverlayPhase.HIDDEN || WakeOverlayActivity.isActiveVisible) {
            controller.hide()
            _isSystemOverlayAttached.value = WakeOverlayActivity.isActiveVisible
        } else {
            controller.updateState(
                phase = phase,
                title = title,
                commandText = commandText,
                tasks = tasks,
                replyPreview = replyPreview,
                audioRms = _audioRms.value
            )
            _isSystemOverlayAttached.value = controller.isAttached
        }
    }

    // =========================================================================
    // FOREGROUND NOTIFICATION
    // =========================================================================

    private fun updateNotification(text: String) {
        _liveStatus.value = text
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Indra Hands-Free Listener",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Always-on background wake word & command assistant"
                setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, WakeWordService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Indra • Sutra Voice")
            .setContentText(text)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setContentIntent(pendingIntent)
            .addAction(0, "Turn Off Mic", stopPendingIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
    }
}
