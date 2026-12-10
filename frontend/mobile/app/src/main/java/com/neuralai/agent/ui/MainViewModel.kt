package com.neuralai.agent.ui

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.neuralai.agent.core.AIState
import com.neuralai.agent.core.NeuralAgent
import com.neuralai.agent.core.StateMachine
import com.neuralai.agent.core.skills.vision.VisionEngine
import com.neuralai.agent.core.voice.TTSEngine
import com.neuralai.agent.core.voice.VoiceEngine
import com.neuralai.agent.data.entities.ChatMessage
import com.neuralai.agent.data.repository.ChatRepository
import com.neuralai.agent.services.WakeWordService
import com.neuralai.agent.ui.components.ChatAttachment
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import javax.inject.Inject

data class ChatSessionSummary(
    val sessionId: String,
    val title: String,
    val lastTimestamp: Long,
    val messageCount: Int
)

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class MainViewModel @Inject constructor(
    private val application: Application,
    private val neuralAgent: NeuralAgent,
    private val stateMachine: StateMachine,
    private val chatRepository: ChatRepository,
    private val ttsEngine: TTSEngine,
    private val voiceEngine: VoiceEngine,
    val visionEngine: VisionEngine
) : AndroidViewModel(application) {

    private val prefs = application.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)

    val aiState: StateFlow<AIState> = stateMachine.currentState
    val systemStatus: StateFlow<String> = stateMachine.systemStatus

    val audioRms: StateFlow<Float> = WakeWordService.audioRms

    private val _activeSessionId = MutableStateFlow(
        prefs.getString("active_chat_session_id", "default") ?: "default"
    )
    val activeSessionId: StateFlow<String> = _activeSessionId.asStateFlow()

    val allMessages: Flow<List<ChatMessage>> = chatRepository.getAllMessagesFlow()

    val messages: StateFlow<List<ChatMessage>> = _activeSessionId
        .flatMapLatest { sid -> chatRepository.getMessagesForSessionFlow(sid) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    val chatSessions: StateFlow<List<ChatSessionSummary>> = chatRepository.getAllMessagesFlow()
        .map { all ->
            all.groupBy { it.sessionId }
                .mapNotNull { (sid, msgs) ->
                    val userMsgs = msgs.filter { it.sender == "user" }
                    if (userMsgs.isEmpty()) return@mapNotNull null
                    val title = userMsgs.first().text.trim()
                        .lineSequence()
                        .firstOrNull { it.isNotBlank() }
                        ?: "New Chat"
                    ChatSessionSummary(
                        sessionId = sid,
                        title = title,
                        lastTimestamp = msgs.maxOfOrNull { it.timestamp } ?: 0L,
                        messageCount = msgs.size
                    )
                }
                .sortedByDescending { it.lastTimestamp }
        }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    private val _isProcessing = MutableStateFlow(false)
    val isProcessing: StateFlow<Boolean> = _isProcessing.asStateFlow()
    private var activeCommandJob: kotlinx.coroutines.Job? = null

    // 24/7 Background Listening State (Stable)
    val isWakeListening: StateFlow<Boolean> = WakeWordService.isServiceRunning

    init {
        viewModelScope.launch {
            chatRepository.deleteLegacyNewChatNotices()
            val currentSid = _activeSessionId.value
            if (chatRepository.getRecentHistoryForSession(currentSid, 1).isEmpty()) {
                addMessage(
                    ChatMessage(
                        text = INDRA_INIT_GREETING,
                        sender = "agent",
                        sessionId = currentSid
                    )
                )
            }
        }

        // Auto-start background wake listener only if mic permission is already granted and enabled
        val micGranted = ContextCompat.checkSelfPermission(
            application,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (micGranted && prefs.getBoolean("wake_mic_enabled", true)) {
            startWakeWordService()
        }

        // Track active assistant state without falsely holding AIState.LISTENING in passive standby
        viewModelScope.launch {
            WakeWordService.isServiceRunning.collect { running ->
                if (!running && stateMachine.currentState.value == AIState.LISTENING) {
                    stateMachine.setState(AIState.IDLE, "READY")
                }
            }
        }

        // Keep background voice logs synced with the currently open chat session
        viewModelScope.launch {
            _activeSessionId.collect { sid ->
                WakeWordService.activeSessionId = sid
            }
        }
    }

    fun startWakeWordService() {
        try {
            val intent = Intent(application, WakeWordService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                application.startForegroundService(intent)
            } else {
                application.startService(intent)
            }
        } catch (e: Exception) {
            viewModelScope.launch {
                addMessage(ChatMessage(text = "Wake word service: ${e.message}", sender = "system", sessionId = _activeSessionId.value))
            }
        }
    }

    fun stopWakeWordService() {
        try {
            application.stopService(Intent(application, WakeWordService::class.java))
        } catch (_: Exception) {
        }
    }

    fun submitCommand(
        text: String,
        attachments: List<ChatAttachment> = emptyList()
    ) {
        if (text.isBlank() && attachments.isEmpty()) return

        activeCommandJob?.cancel()
        _isProcessing.value = true
        val sessionId = _activeSessionId.value

        activeCommandJob = viewModelScope.launch {
            val attachmentLabel = if (attachments.isNotEmpty()) {
                attachments.joinToString(", ") { it.name }.let { names ->
                    if (text.isBlank()) "Attached: $names" else "$text\n\n[Attached: $names]"
                }
            } else {
                text
            }
            addMessage(ChatMessage(text = attachmentLabel, sender = "user", sessionId = sessionId))
            try {
                val images = attachments.mapNotNull { it.base64Image }
                val fileContext = attachments
                    .filter { !it.isImage || it.textSnippet != null }
                    .mapNotNull { att ->
                        att.textSnippet?.let { "### ${att.name} (${att.mimeType})\n$it" }
                    }
                    .joinToString("\n\n")
                    .ifBlank { null }

                val response = if (images.isNotEmpty() || fileContext != null) {
                    neuralAgent.processInputWithAttachments(
                        text = text,
                        imagesBase64 = images,
                        attachedFileContext = fileContext,
                        sessionId = sessionId,
                        speakResult = false
                    )
                } else {
                    neuralAgent.processInput(text, sessionId = sessionId, speakResult = false)
                }
                addMessage(ChatMessage(text = response, sender = "agent", sessionId = sessionId))
                ttsEngine.speakAndWaitForCompletion(response)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                addMessage(ChatMessage(text = "Error: ${e.message}", sender = "system", sessionId = sessionId))
                stateMachine.setState(AIState.ERROR, "SYSTEM ERROR")
            } finally {
                _isProcessing.value = false
                WakeWordService.extendWakeWindow()
                stateMachine.setState(AIState.IDLE, "READY")
            }
        }
    }

    fun stopProcessing() {
        _isProcessing.value = false
        activeCommandJob?.cancel()
        activeCommandJob = null
        neuralAgent.cancelActiveExecution()
        ttsEngine.stopSpeaking()
        stateMachine.setState(AIState.IDLE, "READY")
    }

    val currentSpeechText: StateFlow<String> = WakeWordService.partialSpeech

    fun toggleListening() {
        if (isWakeListening.value) {
            prefs.edit().putBoolean("wake_mic_enabled", false).apply()
            stopWakeWordService()
            stateMachine.setState(AIState.IDLE, "READY")
        } else {
            val micGranted = ContextCompat.checkSelfPermission(
                application,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!micGranted) {
                viewModelScope.launch {
                    addMessage(
                        ChatMessage(
                            text = "Microphone permission is required for hands-free listening. Grant Microphone permission in Android Settings.",
                            sender = "system",
                            sessionId = _activeSessionId.value
                        )
                    )
                }
                return
            }
            prefs.edit().putBoolean("wake_mic_enabled", true).apply()
            startWakeWordService()
        }
    }

    fun triggerVoiceCommand() {
        val micGranted = ContextCompat.checkSelfPermission(
            application,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!micGranted) {
            viewModelScope.launch {
                addMessage(
                    ChatMessage(
                        text = "Microphone permission is required for hands-free listening. Grant Microphone permission in Android Settings.",
                        sender = "system",
                        sessionId = _activeSessionId.value
                    )
                )
            }
            return
        }
        if (!isWakeListening.value) {
            prefs.edit().putBoolean("wake_mic_enabled", true).apply()
            startWakeWordService()
        }
        WakeWordService.triggerWakeFromUi()
    }

    private suspend fun addMessage(message: ChatMessage) {
        chatRepository.addMessage(message)
    }

    fun clearAllMessages() {
        viewModelScope.launch {
            chatRepository.clearHistory()
            val freshSid = "chat-${System.currentTimeMillis()}"
            prefs.edit().putString("active_chat_session_id", freshSid).apply()
            _activeSessionId.value = freshSid
            addMessage(
                ChatMessage(
                    text = INDRA_INIT_GREETING,
                    sender = "agent",
                    sessionId = freshSid
                )
            )
        }
    }

    fun deleteMessage(message: ChatMessage) {
        viewModelScope.launch {
            chatRepository.deleteMessage(message)
        }
    }

    fun selectChatSession(sessionId: String) {
        if (sessionId.isBlank()) return
        prefs.edit().putString("active_chat_session_id", sessionId).apply()
        _activeSessionId.value = sessionId
    }

    fun deleteChatSession(sessionId: String) {
        viewModelScope.launch {
            chatRepository.deleteSession(sessionId)
            if (_activeSessionId.value == sessionId) {
                val freshSid = "chat-${System.currentTimeMillis()}"
                prefs.edit().putString("active_chat_session_id", freshSid).apply()
                _activeSessionId.value = freshSid
                addMessage(
                    ChatMessage(
                        text = INDRA_INIT_GREETING,
                        sender = "agent",
                        sessionId = freshSid
                    )
                )
            }
        }
    }

    fun startNewChat() {
        viewModelScope.launch {
            chatRepository.deleteLegacyNewChatNotices()
            val currentSid = _activeSessionId.value
            val currentMsgs = chatRepository.getRecentHistoryForSession(currentSid, 30)
            val hasUserOrError = currentMsgs.any { it.sender == "user" || it.sender == "system" || it.text.contains("Error") }
            if (!hasUserOrError) {
                // Already in a clean unused session; ensure greeting exists without adding extra noise
                if (currentMsgs.isEmpty()) {
                    addMessage(
                        ChatMessage(
                            text = INDRA_INIT_GREETING,
                            sender = "agent",
                            sessionId = currentSid
                        )
                    )
                }
                return@launch
            }

            // Delete empty/error-only throwaway sessions instead of cluttering history
            if (currentMsgs.none { it.sender == "user" }) {
                chatRepository.deleteSession(currentSid)
            }

            val newSessionId = "chat-${System.currentTimeMillis()}"
            prefs.edit().putString("active_chat_session_id", newSessionId).apply()
            _activeSessionId.value = newSessionId
            addMessage(
                ChatMessage(
                    text = INDRA_INIT_GREETING,
                    sender = "agent",
                    sessionId = newSessionId
                )
            )
        }
    }

    companion object {
        const val INDRA_INIT_GREETING = "Indra interface initialized, sir. All systems are at your disposal. How may I assist you?"
    }
}
