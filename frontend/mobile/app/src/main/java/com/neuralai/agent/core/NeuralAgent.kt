package com.neuralai.agent.core

import com.neuralai.agent.services.AssistantTaskStep
import com.neuralai.agent.services.TaskStepState

import com.neuralai.agent.core.llm.OllamaClient
import com.neuralai.agent.core.llm.SutraPromptHooks
import com.neuralai.agent.core.llm.SutraTurnMessage
import com.neuralai.agent.core.awareness.ScreenActionMatcher
import com.neuralai.agent.core.awareness.ScreenSnapshot
import com.neuralai.agent.data.repository.ChatRepository
import org.json.JSONObject
import com.neuralai.agent.data.repository.MemoryRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import com.neuralai.agent.core.skills.appcontrol.AppControlSkill
import com.neuralai.agent.core.skills.phone.PhoneSkill
import com.neuralai.agent.core.skills.phone.AutonomousCallSkill
import com.neuralai.agent.core.skills.location.LocationSkill
import com.neuralai.agent.core.skills.notification.NotificationSkill
import com.neuralai.agent.core.skills.research.BrowserSkill
import com.neuralai.agent.core.skills.research.DocumentPdfSkill
import com.neuralai.agent.core.skills.research.WebSearchSkill
import com.neuralai.agent.core.skills.sensor.SensorSkill
import com.neuralai.agent.core.skills.vision.VisionEngine
import com.neuralai.agent.core.skills.device.DeviceControlSkill
import com.neuralai.agent.core.graph.AgentGraph
import com.neuralai.agent.core.security.SafetyFramework
import com.neuralai.agent.core.security.AuditLogger
import com.neuralai.agent.core.voice.TTSEngine
import com.neuralai.agent.services.NeuralNotificationListener
import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.delay
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

@Singleton
class NeuralAgent @Inject constructor(
    private val ollamaClient: OllamaClient,
    private val intentParser: IntentParser,
    private val stateMachine: StateMachine,
    private val chatRepository: ChatRepository,
    private val memoryRepository: MemoryRepository,
    private val ttsEngine: TTSEngine,
    private val appControlSkill: AppControlSkill,
    private val phoneSkill: PhoneSkill,
    private val locationSkill: LocationSkill,
    private val notificationSkill: NotificationSkill,
    private val webSearchSkill: WebSearchSkill,
    private val browserSkill: BrowserSkill,
    private val documentPdfSkill: DocumentPdfSkill,
    private val sensorSkill: SensorSkill,
    private val visionEngine: VisionEngine,
    private val deviceControlSkill: DeviceControlSkill,
    private val agentGraph: AgentGraph,
    private val safetyFramework: SafetyFramework,
    private val auditLogger: AuditLogger,
    private val autonomousCallSkill: AutonomousCallSkill,
    @ApplicationContext private val context: Context
) {
    private val systemPrompt = SutraPromptHooks.INDRA_SYSTEM_PROMPT

    private suspend fun loadSessionHistory(sessionId: String?): List<SutraTurnMessage> {
        val sid = sessionId?.takeIf { it.isNotBlank() } ?: return emptyList()
        return try {
            chatRepository.getRecentHistoryForSession(sid, 12).map { msg ->
                val role = if (msg.sender == "user") "user" else "assistant"
                SutraTurnMessage(role = role, content = msg.text)
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    // Track the last opened app and active multi-step research/PDF artifacts
    private var lastOpenedApp: String? = null
    private var lastSearchQuery: String? = null
    private var lastScrapedTitle: String? = null
    private var lastScrapedUrl: String? = null
    private var lastScrapedContent: String? = null
    private var lastGeneratedPdfFile: java.io.File? = null

    @Volatile
    private var executionCancelled = false
    private val executionEpoch = AtomicLong(0L)
    private val activeExecutionJobs = ConcurrentHashMap.newKeySet<Job>()

    fun cancelActiveExecution() {
        executionCancelled = true
        executionEpoch.incrementAndGet()
        ollamaClient.cancelActiveRequests()
        phoneSkill.cancelPendingActions()
        try { ttsEngine.stopSpeaking() } catch (_: Exception) {}
        val jobsSnapshot = activeExecutionJobs.toList()
        activeExecutionJobs.clear()
        jobsSnapshot.forEach { job ->
            try {
                job.cancel(CancellationException("Execution cancelled by user"))
            } catch (_: Throwable) {
            }
        }
        lastOpenedApp = null
        stateMachine.setState(AIState.IDLE, "READY")
    }

    private suspend fun checkNotCancelled(epoch: Long) {
        if (executionCancelled || executionEpoch.get() != epoch || !currentCoroutineContext().isActive) {
            throw CancellationException("Execution cancelled by user")
        }
    }

    // ==========================================
    // PUBLIC ENTRY POINT
    // ==========================================

    suspend fun processInputWithAttachments(
        text: String,
        imagesBase64: List<String>,
        attachedFileContext: String? = null,
        sessionId: String? = null,
        speakResult: Boolean = true
    ): String = withContext(Dispatchers.IO) {
        if (imagesBase64.isEmpty() && attachedFileContext.isNullOrBlank()) {
            return@withContext processInput(text, sessionId = sessionId, speakResult = speakResult)
        }
        executionCancelled = false
        val myEpoch = executionEpoch.incrementAndGet()
        val myJob = currentCoroutineContext()[Job]
        if (myJob != null) activeExecutionJobs.add(myJob)
        try {
            checkNotCancelled(myEpoch)
            stateMachine.setState(AIState.THINKING, "ANALYZING ATTACHMENT...")
            val promptBuilder = StringBuilder()
            if (!attachedFileContext.isNullOrBlank()) {
                promptBuilder.append("[Attached Files]\n").append(attachedFileContext).append("\n\n")
            }
            promptBuilder.append(text.ifBlank { "Please analyze the attached file(s) and summarize or answer clearly." })

            val memoryContext = memoryRepository.searchContext(text)
            val sessionHistory = loadSessionHistory(sessionId)
            checkNotCancelled(myEpoch)
            val response = ollamaClient.chat(
                model = "",
                systemPrompt = systemPrompt,
                userMessage = promptBuilder.toString(),
                images = imagesBase64.ifEmpty { null },
                agentId = "indra",
                memoryContext = memoryContext,
                history = sessionHistory
            )
            checkNotCancelled(myEpoch)
            stateMachine.setState(AIState.IDLE, "READY")
            if (speakResult && !executionCancelled) ttsEngine.speak(response)
            response
        } finally {
            if (myJob != null) activeExecutionJobs.remove(myJob)
        }
    }

    suspend fun processInput(
        input: String,
        sessionId: String? = null,
        speakResult: Boolean = true,
        onStepUpdate: ((List<AssistantTaskStep>) -> Unit)? = null
    ): String = withContext(Dispatchers.IO) {
        executionCancelled = false
        val myEpoch = executionEpoch.incrementAndGet()
        val myJob = currentCoroutineContext()[Job]
        if (myJob != null) activeExecutionJobs.add(myJob)
        try {
            checkNotCancelled(myEpoch)
            val subCommands = splitCompoundCommand(input)
            val liveExternalApp = if (appControlSkill.isServiceActive()) {
                appControlSkill.getLiveExternalAppName()
            } else {
                null
            }
            val inferredAppFromSteps = subCommands.firstNotNullOfOrNull { cmd ->
                appControlSkill.findExplicitAppMention(cmd)
            }

            if (subCommands.size > 1) {
                val results = mutableListOf<String>()
                lastOpenedApp = inferredAppFromSteps ?: liveExternalApp

                var previewOpenedApp: String? = lastOpenedApp
                val steps = subCommands.mapIndexed { idx, cmd ->
                    val trimmed = cmd.trim()
                    val nextCmd = subCommands.getOrNull(idx + 1)?.trim()
                    val previewIntent = resolveContextAwareIntent(trimmed, previewOpenedApp, nextCmd)
                    if (previewIntent == Intent.OPEN_APP) {
                        previewOpenedApp = extractAppName(trimmed)
                    }
                    AssistantTaskStep(
                        id = "step_$idx",
                        label = formatTaskStepLabel(trimmed, previewIntent),
                        agentName = mapIntentToAgentName(previewIntent),
                        state = TaskStepState.PENDING
                    )
                }.toMutableList()
                onStepUpdate?.invoke(steps.toList())

                for (idx in subCommands.indices) {
                    checkNotCancelled(myEpoch)
                    val trimmed = subCommands[idx].trim()
                    val nextCmd = subCommands.getOrNull(idx + 1)?.trim()
                    val intent = resolveContextAwareIntent(trimmed, lastOpenedApp ?: inferredAppFromSteps ?: liveExternalApp, nextCmd)
                    steps[idx] = steps[idx].copy(
                        label = formatTaskStepLabel(trimmed, intent),
                        agentName = mapIntentToAgentName(intent),
                        state = TaskStepState.ACTIVE
                    )
                    onStepUpdate?.invoke(steps.toList())

                    val result = try {
                        executeWithIntent(trimmed, intent, sessionId)
                    } catch (t: Throwable) {
                        steps[idx] = steps[idx].copy(state = TaskStepState.FAILED)
                        onStepUpdate?.invoke(steps.toList())
                        throw t
                    }
                    checkNotCancelled(myEpoch)
                    results.add(result)

                    steps[idx] = steps[idx].copy(
                        state = if (isFailureResult(result)) TaskStepState.FAILED else TaskStepState.DONE
                    )
                    onStepUpdate?.invoke(steps.toList())

                    if (intent == Intent.OPEN_APP) {
                        lastOpenedApp = extractAppName(trimmed)
                    }

                    // Smart delays only when more UI steps follow
                    if (idx < subCommands.lastIndex) {
                        val isBrowserCtx = lastOpenedApp in setOf("brave", "brave browser", "chrome", "edge", "firefox", "opera", "samsung internet", "browser")
                        val delayTime = when (intent) {
                            Intent.OPEN_APP, Intent.INSTALL_APP, Intent.UNINSTALL_APP -> 2200L
                            Intent.TAP, Intent.LONG_PRESS -> if (isBrowserCtx) 3200L else 1200L
                            Intent.TYPE_TEXT -> when {
                                trimmed.lowercase().matches(Regex("^(type|write|enter)\\b.*")) -> 750L
                                isBrowserCtx -> 2800L
                                lastOpenedApp != null -> 2200L
                                else -> 900L
                            }
                            Intent.SWIPE -> 800L
                            Intent.TOGGLE_SETTING, Intent.VOLUME_CONTROL, Intent.BRIGHTNESS -> 400L
                            else -> 400L
                        }
                        kotlinx.coroutines.delay(delayTime)
                        checkNotCancelled(myEpoch)
                    }
                }
                val combined = results.joinToString("\n")
                stateMachine.setState(AIState.IDLE, "READY")
                if (speakResult && !executionCancelled) ttsEngine.speak(combined)
                lastOpenedApp = null
                return@withContext combined
            }

            lastOpenedApp = inferredAppFromSteps ?: liveExternalApp
            val singleIntent = resolveContextAwareIntent(input.trim(), lastOpenedApp, null)
            val singleStep = AssistantTaskStep(
                id = "step_0",
                label = formatTaskStepLabel(input, singleIntent),
                agentName = mapIntentToAgentName(singleIntent),
                state = TaskStepState.ACTIVE
            )
            onStepUpdate?.invoke(listOf(singleStep))

            var latestDynamicSteps: List<AssistantTaskStep>? = null
            val stepProxy: ((List<AssistantTaskStep>) -> Unit)? = if (onStepUpdate != null) {
                { updated ->
                    if (!executionCancelled) {
                        latestDynamicSteps = updated
                        onStepUpdate(updated)
                    }
                }
            } else {
                null
            }

            val response = try {
                executeWithIntent(input.trim(), singleIntent, sessionId, stepProxy)
            } catch (t: Throwable) {
                val failedList = latestDynamicSteps?.mapIndexed { idx, s ->
                    if (idx == latestDynamicSteps!!.lastIndex && s.state == TaskStepState.ACTIVE) {
                        s.copy(state = TaskStepState.FAILED)
                    } else {
                        s
                    }
                } ?: listOf(singleStep.copy(state = TaskStepState.FAILED))
                if (t !is CancellationException) {
                    onStepUpdate?.invoke(failedList)
                }
                throw t
            }
            checkNotCancelled(myEpoch)
            val isFail = isFailureResult(response)
            val finalList = latestDynamicSteps?.mapIndexed { idx, s ->
                if (idx == latestDynamicSteps!!.lastIndex && s.state == TaskStepState.ACTIVE) {
                    s.copy(state = if (isFail) TaskStepState.FAILED else TaskStepState.DONE)
                } else {
                    s
                }
            } ?: listOf(singleStep.copy(state = if (isFail) TaskStepState.FAILED else TaskStepState.DONE))
            onStepUpdate?.invoke(finalList)
            stateMachine.setState(AIState.IDLE, "READY")
            if (speakResult && !executionCancelled) ttsEngine.speak(response)
            lastOpenedApp = null
            return@withContext response
        } finally {
            if (myJob != null) activeExecutionJobs.remove(myJob)
        }
    }

    private fun mapIntentToAgentName(intent: Intent): String = when (intent) {
        Intent.TRADING -> "Kubera"
        Intent.WEB_SEARCH, Intent.SCRAPE_PAGE -> "Web"
        Intent.AUTONOMOUS_CALL, Intent.ACCEPT_CALL, Intent.AUTO_ANSWER_TOGGLE -> "Phone"
        Intent.CHAT, Intent.MEMORY_RECALL, Intent.VISION_ANALYZE, Intent.TAKE_PHOTO, Intent.MAKE_PDF -> "Indra"
        else -> "Vayu"
    }

    private fun formatTaskStepLabel(rawCmd: String, intent: Intent): String {
        val cleaned = rawCmd
            .trim()
            .replace(Regex("^(?:(?:hey|hi|hii|heyy|hello)\\s+(?:sutra|indra|bro)|please|can you|could you|hey|sutra|indra)\\s+", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\s+"), " ")
            .trim()
        val text = if (cleaned.isNotBlank()) cleaned else when (intent) {
            Intent.CHAT -> "Process request"
            Intent.OPEN_APP -> "Open application"
            Intent.WEB_SEARCH -> "Search the web"
            Intent.TRADING -> "Analyze market"
            else -> "Execute command"
        }
        val cap = text.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }
        return if (cap.length > 64) cap.take(61) + "..." else cap
    }

    private fun isFailureResult(result: String): Boolean {
        val trimmed = result.trimStart()
        val lower = trimmed.lowercase()
        return trimmed.startsWith("⛔") ||
            trimmed.startsWith("❌") ||
            trimmed.startsWith("⚠️") ||
            lower.startsWith("could not ") ||
            lower.startsWith("failed to ") ||
            lower.startsWith("error communicating") ||
            lower.startsWith("error encountered") ||
            lower.startsWith("error:") ||
            lower.startsWith("error during") ||
            lower.startsWith("local ollama error") ||
            lower.startsWith("empty response from ") ||
            lower.startsWith("i couldn't ") ||
            lower.startsWith("unable to ") ||
            lower.startsWith("enable accessibility") ||
            lower.startsWith("accessibility service") ||
            lower.startsWith("sorry, i couldn't") ||
            lower.startsWith("sorry, unable") ||
            lower.startsWith("request timed out") ||
            lower.startsWith("timed out")
    }

    // ==========================================
    // CONTEXT-AWARE INTENT RESOLUTION
    // ==========================================

    private fun resolveContextAwareIntent(
        input: String,
        activeApp: String? = lastOpenedApp,
        nextCommand: String? = null
    ): Intent {
        val baseIntent = intentParser.parse(input)

        // If user is already inside or targeting an app and says "search X", run in-app search.
        if (activeApp != null && baseIntent == Intent.WEB_SEARCH) {
            return Intent.TYPE_TEXT
        }

        // Only map bare "play"/"play the video" to top search result when NOT already on a watch player.
        val trimmedLower = input.lowercase().trim()
        if (activeApp in setOf("youtube", "youtube music", "spotify") &&
            baseIntent == Intent.MEDIA_CONTROL &&
            trimmedLower.matches(Regex("^(?:now\\s+)?play(?:\\s+(?:the\\s+|this\\s+|that\\s+)?(?:video|song|track|music|one|it))?$")) &&
            !appControlSkill.isWatchPlayerActive()
        ) {
            return Intent.TAP
        }

        // If STT dropped "search" before an item phrase (e.g. "songs" before "play the first song"
        // while inside YouTube / Spotify / Play Store), route it as in-app search instead of chat.
        if (activeApp != null && baseIntent == Intent.CHAT && nextCommand != null) {
            val searchableApp = activeApp in setOf(
                "youtube", "youtube music", "spotify", "play store", "chrome", "instagram", "settings"
            )
            val nextIntent = intentParser.parse(nextCommand)
            val wordCount = input.trim().split(Regex("\\s+")).size
            if (searchableApp && wordCount in 1..6 &&
                (nextIntent == Intent.TAP || nextIntent == Intent.MEDIA_CONTROL) &&
                !isConversationalQuery(input.lowercase())
            ) {
                return Intent.TYPE_TEXT
            }
        }

        return baseIntent
    }

    // ==========================================
    // COMPOUND COMMAND SPLITTER
    // ==========================================

    private fun splitCompoundCommand(input: String): List<String> {
        val actionKeywords = listOf(
            "open", "launch", "start", "send", "call", "search", "find", "turn", "play",
            "close", "exit", "set", "text", "message", "tap", "press", "type", "swipe",
            "scroll", "take", "install", "uninstall", "click", "go to", "navigate",
            "share", "long press", "mute", "unmute", "pause", "resume", "skip",
            "next", "previous", "enable", "disable", "toggle",
            "increase", "decrease", "raise", "lower", "boost", "reduce", "adjust",
            "dim", "brighten", "volume", "brightness", "max", "full", "make", "create",
            "generate", "convert", "export", "scrape", "extract", "crawl", "put",
            "keep", "screenshot", "read", "describe", "check"
        )
        val lower = input.lowercase().trim()

        // Split "<open|launch|start> <appName> <in-app action...>" even when the user omits "and"/"then".
        val openPrefixMatch = Regex("^(open|launch|start)\\s+(.+)$").find(lower)
        if (openPrefixMatch != null) {
            val openVerb = openPrefixMatch.groupValues[1]
            val restAfterVerb = openPrefixMatch.groupValues[2].trim()
            val knownApp = appControlSkill.findLeadingKnownApp(restAfterVerb)
            if (knownApp != null && restAfterVerb.length > knownApp.length) {
                val remainder = restAfterVerb.substring(knownApp.length).trim()
                    .removePrefix("and ")
                    .removePrefix("then ")
                    .trim()
                val startsAction = remainder.matches(
                    Regex("^(search|find|look\\s*up|play|type|scroll|swipe|tap|press|click|scrape|extract|make|create|send|message|text|open|go\\s+to)\\b.*")
                )
                if (startsAction && !remainder.matches(Regex("^play\\s+(store|games|books|services|pass)\\b.*"))) {
                    return listOf("$openVerb $knownApp") + splitCompoundCommand(remainder)
                }
            } else {
                val genericSplit = Regex("^([a-z0-9]{2,20})\\s+((?:search|find|look\\s*up|scroll|swipe|press|tap|click|scrape|make|create|send)\\b.+)$")
                    .find(restAfterVerb)
                if (genericSplit != null) {
                    val appCandidate = genericSplit.groupValues[1].trim()
                    val remainder = genericSplit.groupValues[2].trim()
                    return listOf("$openVerb $appCandidate") + splitCompoundCommand(remainder)
                }
            }
        }

        val delimiters = listOf(" and ", " then ", " after that ", " also ", ", ", " go to ")

        var earliestDelim: String? = null
        var earliestIndex = Int.MAX_VALUE

        for (delim in delimiters) {
            val delimIndex = lower.indexOf(delim)
            if (delimIndex in 1 until earliestIndex) {
                var afterDelim = lower.substring(delimIndex + delim.length).trimStart()
                if (delim == " go to ") {
                    afterDelim = "go to $afterDelim"
                }

                val startsWithAction = actionKeywords.any { kw ->
                    afterDelim == kw || afterDelim.startsWith("$kw ")
                } || delim == " go to "

                if (startsWithAction) {
                    earliestIndex = delimIndex
                    earliestDelim = delim
                }
            }
        }

        if (earliestDelim != null) {
            val first = lower.substring(0, earliestIndex).trim()
            var second = lower.substring(earliestIndex + earliestDelim.length).trimStart()
            if (earliestDelim == " go to ") {
                second = "go to $second"
            }
            return splitCompoundCommand(first) + splitCompoundCommand(second)
        }

        return splitImplicitClauses(lower)
    }

    /**
     * Splits un-delimited multi-step commands such as
     * "search song play the first video" or "play the first video volume 100%".
     */
    private fun splitImplicitClauses(lower: String): List<String> {
        val searchTailMatch = Regex(
            "^((?:search|find|look\\s*up)\\s+(?:for\\s+)?\\S.*?)\\s+((?:play|open|tap|press|hit|click|select|choose|watch|start)\\s+(?:(?:the|this|that)\\s+)?(?:first|1st|second|2nd|third|3rd|fourth|4th|top|link|result|site|website|page|video|song|track|clip|reel|short|one)\\b.*|(?:scrape|extract|crawl)\\b.*|(?:make|create|generate|convert|export|save)(?:\\s+(?:it|that|this))?(?:\\s+(?:into|as|to))?\\s+(?:a\\s+|the\\s+)?pdf\\b.*|(?:send|share|deliver)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:pdf|report|file|document)\\b.*|(?:increase|decrease|raise|lower|boost|reduce|set|turn)\\s+(?:the\\s+)?(?:volume|brightness)\\b.*|(?:volume|brightness)\\s+(?:up|down|max|min|full|\\d+).*|(?:scroll|swipe)\\s+(?:up|down|left|right)\\b.*|(?:mute|unmute|pause|resume)\\b.*)$"
        ).find(lower)
        if (searchTailMatch != null) {
            val left = searchTailMatch.groupValues[1].trim()
            val right = searchTailMatch.groupValues[2].trim()
            val connectsPhrase = left.endsWith(" to") || left.endsWith(" how") ||
                left.endsWith(" of") || left.endsWith(" about") || left.endsWith(" for")
            if (!connectsPhrase && left.isNotBlank() && right.isNotBlank() && left.length < lower.length && right.length < lower.length) {
                return listOf(left) + splitCompoundCommand(right)
            }
        }

        val linkActionTailMatch = Regex(
            "^((?:play|open|tap|press|hit|click|select|choose)\\s+(?:(?:the|this|that)\\s+)?(?:first|1st|second|2nd|third|3rd|fourth|4th|top)\\s+(?:link|result|site|website|page|article|video|song|track|item|one))\\s+((?:scrape|extract|crawl|read|summarize|make|create|generate|convert|export|save|send|share|scroll|swipe|volume|brightness|increase|decrease|mute|unmute|press|tap|click|open)\\b.*)$"
        ).find(lower)
        if (linkActionTailMatch != null) {
            val left = linkActionTailMatch.groupValues[1].trim()
            val right = linkActionTailMatch.groupValues[2].trim()
            if (left.isNotBlank() && right.isNotBlank()) {
                return listOf(left) + splitCompoundCommand(right)
            }
        }

        val workflowTailMatch = Regex(
            "^(.+?)\\s+((?:scrape|extract|crawl)\\s+(?:(?:the|this|that)\\s+)?(?:website|web\\s*page|webpage|site|page|article|content|it)\\b.*|(?:make|create|generate|build|convert|export|save)(?:\\s+(?:it|that|this))?(?:\\s+(?:into|as|to))?\\s+(?:a\\s+|the\\s+)?pdf\\b.*|(?:send|share|deliver|forward)\\s+(?:(?:the|this|that)\\s+)?(?:pdf|report|file|document)\\b.*)$"
        ).find(lower)
        if (workflowTailMatch != null) {
            val left = workflowTailMatch.groupValues[1].trim()
            val right = workflowTailMatch.groupValues[2].trim()
            val skipLeft = left.endsWith(" to") || left.endsWith(" for") || left.endsWith(" about") ||
                left.matches(Regex("^(?:search|find|make|create|generate|scrape|extract|send|share)$"))
            if (!skipLeft && left.isNotBlank() && right.isNotBlank() && left.length < lower.length && right.length < lower.length) {
                return splitCompoundCommand(left) + splitCompoundCommand(right)
            }
        }

        val deviceTailMatch = Regex(
            "^(.+?)\\s+((?:(?:increase|decrease|raise|lower|boost|reduce|adjust|set|turn|make|put)\\s+(?:the\\s+)?)?(?:volume|brightness)\\s+(?:to\\s+|at\\s+|up|down|max|min|full|\\d+).*|(?:mute|unmute|go\\s+back|go\\s+home|take\\s+(?:a\\s+)?screenshot)\\b.*)$"
        ).find(lower)
        if (deviceTailMatch != null) {
            val left = deviceTailMatch.groupValues[1].trim()
            val right = deviceTailMatch.groupValues[2].trim()
            val skipLeft = left.endsWith(" for") || left.endsWith(" about") || left.endsWith(" of") ||
                left.matches(Regex("^(?:search|find|look\\s*up)$"))
            if (!skipLeft && left.isNotBlank() && right.isNotBlank() && left.length < lower.length && right.length < lower.length) {
                return splitCompoundCommand(left) + splitCompoundCommand(right)
            }
        }

        return listOf(lower)
    }

    fun isUnclearSttNoise(input: String): Boolean {
        val clean = input.trim().lowercase().replace(Regex("[^a-z0-9\\u0900-\\u0DFF\\s]"), "").trim()
        if (clean.length < 2) return true
        return clean in setOf("uh", "um", "umm", "hmm", "hm", "ah", "eh", "oh", "unk")
    }

    fun isQuestionOrConversationalTurn(input: String, response: String): Boolean {
        if (isFailureResult(response)) return false
        val trimmed = input.trim()
        val intent = intentParser.parse(trimmed)
        return when (intent) {
            Intent.CHAT -> {
                !response.startsWith("Selected ") &&
                    !response.startsWith("Completed ") &&
                    !response.startsWith("Clicked ") &&
                    !response.startsWith("Opened ") &&
                    !response.startsWith("Tapped ") &&
                    !response.startsWith("Sent ")
            }
            Intent.WEB_SEARCH -> !response.startsWith("Searching for ")
            Intent.MEMORY_RECALL, Intent.READ_SCREEN, Intent.READ_NOTIFICATIONS, Intent.SENSOR_DATA -> true
            else -> false
        }
    }

    // ==========================================
    // INTENT EXECUTION
    // ==========================================

    private suspend fun executeWithIntent(
        input: String,
        intent: Intent,
        sessionId: String? = null,
        onStepUpdate: ((List<AssistantTaskStep>) -> Unit)? = null
    ): String {
        val safety = safetyFramework.evaluate(input)
        if (!safety.isAllowed) {
            auditLogger.log("BLOCKED", input, safety.reason)
            return "⛔ ${safety.reason}"
        }
        if (safety.requiresConsent) {
            auditLogger.log("CONSENT_REQUIRED", input, safety.reason)
        }
        return executeIntent(input, intent, sessionId, onStepUpdate)
    }

    private suspend fun executeSingleCommand(input: String, sessionId: String? = null): String {
        val safety = safetyFramework.evaluate(input)
        if (!safety.isAllowed) {
            auditLogger.log("BLOCKED", input, safety.reason)
            return "⛔ ${safety.reason}"
        }
        if (safety.requiresConsent) {
            auditLogger.log("CONSENT_REQUIRED", input, safety.reason)
        }
        val intent = intentParser.parse(input)
        return executeIntent(input, intent, sessionId, null)
    }

    // ==========================================
    // CORE INTENT ROUTER (ALL 28 INTENTS)
    // ==========================================

    private suspend fun executeIntent(
        input: String,
        intent: Intent,
        sessionId: String? = null,
        onStepUpdate: ((List<AssistantTaskStep>) -> Unit)? = null
    ): String {
        val lower = input.lowercase().trim()
        
        return when (intent) {

            // ── CHAT / UNIVERSAL SCREEN-AWARE AGENT ───────────────
            Intent.CHAT -> {
                val activeSnap = if (appControlSkill.isServiceActive()) {
                    appControlSkill.captureRichScreenSnapshot(visionEngine)
                } else {
                    null
                }
                val isExternalAppOnScreen = activeSnap != null &&
                    activeSnap.packageName != "com.neuralai.agent" &&
                    activeSnap.packageName != "com.android.systemui" &&
                    activeSnap.elements.isNotEmpty()

                val runAgent = when {
                    isExternalAppOnScreen && shouldUseScreenAgent(lower, activeSnap!!) -> true
                    appControlSkill.isServiceActive() && isCrossAppAutomationRequest(lower) -> true
                    else -> false
                }

                if (runAgent) {
                    val startSnap = activeSnap ?: ScreenSnapshot(
                        packageName = "com.neuralai.agent",
                        appName = "Sutra",
                        normalizedAppKey = "sutra",
                        screenWidth = 1080,
                        screenHeight = 2400,
                        timestampMs = System.currentTimeMillis(),
                        hasFocusedInput = false,
                        scrollable = false,
                        elements = emptyList()
                    )
                    executeScreenAwareGoal(input, startSnap, onStepUpdate)
                } else {
                    stateMachine.setState(AIState.THINKING, "GENERATING RESPONSE...")
                    val memoryContext = memoryRepository.searchContext(input)
                    val sessionHistory = loadSessionHistory(sessionId)
                    val promptWithContext = if (isExternalAppOnScreen &&
                        lower.matches(Regex(".*\\b(screen|app|here|this|page|video|chat)\\b.*"))
                    ) {
                        "$input\n\n[Active Screen Context: App=${activeSnap!!.appName} (${activeSnap.packageName}), Visible=${activeSnap.toCompactLabelList()}]"
                    } else {
                        input
                    }
                    ollamaClient.chat(
                        model = "",
                        systemPrompt = systemPrompt,
                        userMessage = promptWithContext,
                        agentId = "indra",
                        memoryContext = memoryContext,
                        history = sessionHistory
                    )
                }
            }

            // ── WEB SEARCH ────────────────────────────────────────
            Intent.WEB_SEARCH -> {
                val targetAppMatch = Regex("\\b(?:on|in)\\s+(youtube\\s+music|youtube|spotify)\\b").find(lower)
                if (targetAppMatch != null) {
                    stateMachine.setState(AIState.EXECUTING, "SEARCHING IN APP...")
                    val targetApp = targetAppMatch.groupValues[1].trim()
                    val cleanQuery = lower
                        .replace(Regex("\\b(?:on|in)\\s+(youtube\\s+music|youtube|spotify)\\b"), " ")
                        .replace(Regex("\\b(search|look\\s*up|find|for)\\b"), " ")
                        .replace(Regex("\\s+"), " ")
                        .trim()
                    if (cleanQuery.isBlank()) {
                        "Please tell me what to search for in $targetApp."
                    } else {
                        lastOpenedApp = targetApp
                        lastSearchQuery = cleanQuery
                        val searched = appControlSkill.searchInApp(targetApp, cleanQuery)
                        if (searched) {
                            "Searching for \"$cleanQuery\" in $targetApp."
                        } else if (!appControlSkill.isServiceActive()) {
                            "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility."
                        } else {
                            "Could not search for \"$cleanQuery\" in $targetApp."
                        }
                    }
                } else {
                    stateMachine.setState(AIState.EXECUTING, "SEARCHING THE WEB...")
                    val query = lower
                        .replace(Regex("\\b(search|for|who is|what is|look\\s*up)\\b"), " ")
                        .replace(Regex("\\s+"), " ")
                        .trim()
                    lastSearchQuery = query
                    val results = webSearchSkill.search(query)
                    if (results.isEmpty()) {
                        "I couldn't find any search results for '$query'."
                    } else {
                        val topResult = results.first()
                        stateMachine.setState(AIState.EXECUTING, "READING SITE DATA...")
                        val pageText = webSearchSkill.fetchPage(topResult.url)
                        stateMachine.setState(AIState.THINKING, "ANALYZING ARTICLE...")
                        val memoryContext = memoryRepository.searchContext(input)
                        val sessionHistory = loadSessionHistory(sessionId)
                        ollamaClient.chat(
                            model = "",
                            systemPrompt = systemPrompt,
                            userMessage = "User Query: \"$input\"\nArticle: ${topResult.title}\n$pageText",
                            agentId = "web",
                            memoryContext = memoryContext,
                            history = sessionHistory
                        )
                    }
                }
            }

            // ── OPEN APP / UI ELEMENT / MULTI-STEP OPEN ─────────────
            Intent.OPEN_APP -> {
                val isIncognitoRequest = lower.matches(
                    Regex(".*(?:\\bincognito\\b|\\bprivate\\s*(?:tab|window|mode|browsing)\\b|इंकॉग्निटो|प्रायव्हेट\\s*टॅब).*")
                )
                if (isIncognitoRequest) {
                    stateMachine.setState(AIState.EXECUTING, "OPENING PRIVATE TAB...")
                    val explicitBrowser = appControlSkill.findExplicitBrowserMention(lower)
                        ?: lastOpenedApp?.takeIf { it in setOf("brave", "brave browser", "chrome", "edge", "firefox", "opera", "samsung internet") }
                        ?: "brave"
                    if (!appControlSkill.isServiceActive()) {
                        "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility to open a Private/Incognito tab."
                    } else {
                        val ok = appControlSkill.openIncognitoTab(explicitBrowser)
                        val label = explicitBrowser.replaceFirstChar { it.uppercase() }
                        if (ok) {
                            lastOpenedApp = explicitBrowser
                            "Opened a new Private/Incognito tab in $label."
                        } else {
                            "Opened $label, but could not automatically open a Private/Incognito tab."
                        }
                    }
                } else {
                    stateMachine.setState(AIState.EXECUTING, "LAUNCHING APPLICATION...")
                    val appName = extractAppName(lower)
                    if (appName.isBlank()) "Please specify an app name."
                    else {
                        val success = appControlSkill.launchApp(appName)
                    if (success) {
                        "Opening $appName."
                    } else {
                        val explicitTargetApp = appControlSkill.findExplicitAppMention(lower)
                        val sectionInExplicitApp = if (explicitTargetApp != null && !appName.equals(explicitTargetApp, ignoreCase = true)) {
                            appName.replace(Regex("\\b(?:on|in|via|from)\\s+${Regex.escape(explicitTargetApp)}\\b", RegexOption.IGNORE_CASE), "")
                                .replace(Regex("\\s+"), " ")
                                .trim()
                        } else {
                            ""
                        }
                        if (explicitTargetApp != null && sectionInExplicitApp.isNotBlank()) {
                            val currentLive = appControlSkill.getLiveExternalAppName()
                            val launchedTarget = currentLive == explicitTargetApp || appControlSkill.launchApp(explicitTargetApp)
                            if (launchedTarget) {
                                if (currentLive != explicitTargetApp) kotlinx.coroutines.delay(1900L)
                                val tapped = appControlSkill.tapMatchingElement(sectionInExplicitApp, minScore = 0.50)
                                if (tapped != null) {
                                    "Opened \"${tapped.label}\" in $explicitTargetApp."
                                } else {
                                    val snap = appControlSkill.captureRichScreenSnapshot(visionEngine)
                                    if (snap != null && snap.packageName != "com.neuralai.agent") {
                                        executeScreenAwareGoal(input, snap, onStepUpdate)
                                    } else {
                                        "Opened $explicitTargetApp, could not find \"$sectionInExplicitApp\"."
                                    }
                                }
                            } else {
                                "Could not find $explicitTargetApp on this device."
                            }
                        } else {
                            val onScreen = appControlSkill.tapMatchingElement(appName, minScore = 0.50)
                            if (onScreen != null) {
                                "Opened \"${onScreen.label}\" on screen."
                            } else {
                                val richSnap = if (appControlSkill.isServiceActive()) {
                                    appControlSkill.captureRichScreenSnapshot(visionEngine, forceOcr = true)
                                } else {
                                    null
                                }
                                val ocrMatch = richSnap?.let {
                                    ScreenActionMatcher.findBestMatchingElement(it, appName, clickableOnly = true)
                                }?.takeIf { !it.first.label.contains(input, ignoreCase = true) }
                                if (ocrMatch != null && ocrMatch.second >= 0.52 &&
                                    appControlSkill.performElementAction(richSnap, ocrMatch.first.id, "click")
                                ) {
                                    "Opened \"${ocrMatch.first.label}\" on screen."
                                } else if (richSnap != null && richSnap.packageName != "com.neuralai.agent") {
                                    executeScreenAwareGoal(input, richSnap, onStepUpdate)
                                } else {
                                    "Could not find $appName on this device."
                                }
                            }
                        }
                    }
                }
                }
            }

            // ── CLOSE APP ─────────────────────────────────────────
            Intent.CLOSE_APP -> {
                stateMachine.setState(AIState.EXECUTING, "CLOSING APPLICATION...")
                val appName = lower
                    .replace(Regex("(close|exit|quit|kill|force\\s*stop|band\\s+(?:kar|karo|kara)|बंद\\s*(?:कर|करा)|the|app|please)"), "")
                    .replace(Regex("\\s+"), " ")
                    .trim()
                if (appName.isBlank()) {
                    appControlSkill.goBack()
                    appControlSkill.goHome()
                    "Closed current app."
                } else {
                    val success = appControlSkill.closeApp(appName)
                    if (success) "Closed $appName." else "Could not close $appName."
                }
            }

            // ── GO BACK ───────────────────────────────────────────
            Intent.GO_BACK -> {
                val success = appControlSkill.goBack()
                if (success) "Pressed Back." else "Back action failed."
            }

            // ── GO HOME ───────────────────────────────────────────
            Intent.GO_HOME -> {
                val success = appControlSkill.goHome()
                if (success) "Returned to Home screen." else "Home action failed."
            }

            // ── TAP ───────────────────────────────────────────────
            Intent.TAP -> {
                stateMachine.setState(AIState.EXECUTING, "TAPPING ON SCREEN...")
                val ordinalIndex = extractOrdinalResultIndex(lower)
                if (!appControlSkill.isServiceActive()) {
                    "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility."
                } else if (ordinalIndex != null) {
                    val targetAppMatch = Regex("\\b(?:on|in)\\s+(youtube\\s+music|youtube|spotify)\\b").find(lower)
                    val explicitApp = targetAppMatch?.groupValues?.get(1)?.trim()
                    val currentExtApp = appControlSkill.getLiveExternalAppName()
                    if (explicitApp != null && currentExtApp != explicitApp) {
                        appControlSkill.launchApp(explicitApp)
                        kotlinx.coroutines.delay(1800L)
                    }
                    val success = appControlSkill.tapSearchResult(ordinalIndex)
                    if (success) {
                        val isMediaApp = currentExtApp in setOf("youtube", "youtube music", "spotify") ||
                            lastOpenedApp in setOf("youtube", "youtube music", "spotify")
                        if (isMediaApp) "Playing result #${ordinalIndex + 1}." else "Opened result #${ordinalIndex + 1}."
                    } else {
                        "Could not find result #${ordinalIndex + 1} on screen."
                    }
                } else {
                    val target = cleanTapTarget(lower)
                    if (target.equals("Send", ignoreCase = true)) {
                        if (appControlSkill.tapSendButtonOnScreen()) {
                            "Sent."
                        } else {
                            "Could not find a Send button on screen."
                        }
                    } else {
                        val matched = appControlSkill.tapMatchingElement(target, minScore = 0.48)
                        if (matched != null) {
                            "Tapped on \"${matched.label.ifBlank { target }}\"."
                        } else if (appControlSkill.tapOnScreen(target)) {
                            "Tapped on \"$target\"."
                        } else {
                            val richSnap = appControlSkill.captureRichScreenSnapshot(visionEngine, forceOcr = true)
                            val ocrMatch = richSnap?.let {
                                ScreenActionMatcher.findBestMatchingElement(it, target, clickableOnly = true)
                            }?.takeIf { !it.first.label.contains(input, ignoreCase = true) }
                            if (ocrMatch != null && ocrMatch.second >= 0.50 &&
                                appControlSkill.performElementAction(richSnap, ocrMatch.first.id, "click")
                            ) {
                                "Tapped on \"${ocrMatch.first.label}\"."
                            } else if (richSnap != null) {
                                executeScreenAwareGoal(input, richSnap, onStepUpdate)
                            } else {
                                "Could not find \"$target\" on screen."
                            }
                        }
                    }
                }
            }

            // ── LONG PRESS ────────────────────────────────────────
            Intent.LONG_PRESS -> {
                stateMachine.setState(AIState.EXECUTING, "LONG PRESSING...")
                val target = lower.replace(Regex("\\b(long\\s*press|long\\s*click|hold|press\\s*and\\s*hold|on|the)\\b"), "").trim()
                if (!appControlSkill.isServiceActive()) {
                    "⚠️ Accessibility Service not enabled."
                } else {
                    val success = appControlSkill.longPressOnScreen(target)
                    if (success) "Long-pressed on \"$target\"." else "Could not find \"$target\" to long-press."
                }
            }

            // ── TYPE TEXT / IN-APP SEARCH / CROSS-APP MESSAGE ─────
            Intent.TYPE_TEXT -> {
                stateMachine.setState(AIState.EXECUTING, "TYPING TEXT...")

                val liveApp = if (appControlSkill.isServiceActive()) appControlSkill.getLiveExternalAppName() else null
                val explicitApp = appControlSkill.findExplicitAppMention(lower)
                val searchApp = explicitApp ?: lastOpenedApp ?: liveApp

                val isPureTypeCmd = lower.matches(Regex("^type\\b.*"))
                val wantsPdfOrFileSend = !isPureTypeCmd &&
                    lower.matches(Regex(".*\\b(send|share|deliver|forward|message)\\b.*")) &&
                    lower.matches(Regex(".*\\b(pdf|report|document|doc|this\\s+file|the\\s+file|scraped\\s+file)\\b.*"))
                val looksLikeMessage = !isPureTypeCmd &&
                    !lower.startsWith("search ") &&
                    !lower.matches(Regex(".*\\b(?:email|mail|voice\\s*message|voice\\s*note|photo|picture|screenshot|location|sos)\\b.*")) &&
                    (lower.contains("whatsapp") ||
                        lower.contains("whats app") ||
                        lower.contains(" to ") ||
                        lower.matches(Regex(".*\\b(send|sending|message|massage|dm|pm|text|ping|msg)\\b.*")))

                if (wantsPdfOrFileSend) {
                    val (_, contact, _) = parseCrossAppMessageCommand(input, explicitApp ?: lastOpenedApp ?: liveApp)
                    if (lastGeneratedPdfFile == null || lastGeneratedPdfFile?.exists() != true) {
                        performMakePdf()
                    }
                    val pdfFile = lastGeneratedPdfFile
                    if (pdfFile == null || !pdfFile.exists()) {
                        "Could not create a PDF file to send."
                    } else {
                        phoneSkill.sendWhatsAppFile(contact, pdfFile, lastScrapedTitle.orEmpty())
                    }
                } else if (looksLikeMessage) {
                    val (parsedApp, contact, msg) = parseCrossAppMessageCommand(input, explicitApp ?: lastOpenedApp ?: liveApp)
                    val targetMsgApp = (parsedApp ?: explicitApp ?: lastOpenedApp ?: liveApp)?.lowercase()
                    if (contact.isNotBlank()) {
                        val chosenApp = targetMsgApp ?: "whatsapp"
                        if (chosenApp == "whatsapp") {
                            phoneSkill.sendWhatsAppMessage(contact, msg)
                        } else {
                            appControlSkill.sendMessageInApp(chosenApp, contact, msg, visionEngine)
                        }
                    } else if (!appControlSkill.isServiceActive()) {
                        "⚠️ Accessibility Service not enabled."
                    } else {
                        val liveSnap = appControlSkill.captureScreenSnapshot()
                        val hasChatComposer = liveSnap != null && ScreenActionMatcher.findMessageInput(liveSnap) != null
                        val inChatApp = targetMsgApp in setOf(
                            "whatsapp", "instagram", "telegram", "messages", "messenger", "snapchat", "discord"
                        )
                        if (msg.isBlank() || msg.equals("it", ignoreCase = true) || msg.equals("this", ignoreCase = true)) {
                            if (appControlSkill.tapSendButtonOnScreen()) {
                                "Sent."
                            } else {
                                "Could not tell what message or recipient to send."
                            }
                        } else if (hasChatComposer || inChatApp) {
                            val typed = appControlSkill.findAndType("Message", msg, submitIme = false)
                            if (typed) {
                                kotlinx.coroutines.delay(550L)
                                if (appControlSkill.tapSendButtonOnScreen()) {
                                    "Sent \"$msg\"."
                                } else {
                                    "Typed \"$msg\", but could not press Send."
                                }
                            } else {
                                "Could not find a message box on screen."
                            }
                        } else if (appControlSkill.findAndType(null, msg, submitIme = false)) {
                            "Typed: \"$msg\""
                        } else {
                            "Tell me who to send \"$msg\" to (for example: \"send $msg to Avi on Instagram\")."
                        }
                    }
                }
                // In-app search context (explicit "search ..." OR inferred query inside a real non-launcher app)
                else if (searchApp != null && !lower.matches(Regex("^(type|write|enter)\\b.*"))) {
                    val query = lower
                        .replace(Regex("\\b(search|look\\s*up|find|for)\\b"), " ")
                        .replace(Regex("\\s+"), " ")
                        .trim()
                    if (query.isBlank()) {
                        val searchBtn = appControlSkill.tapMatchingElement("search", minScore = 0.50)
                        if (searchBtn != null) "Opened search in $searchApp."
                        else "Please tell me what to search for in $searchApp."
                    } else {
                        lastOpenedApp = searchApp
                        lastSearchQuery = query
                        val searched = appControlSkill.searchInApp(searchApp, query)
                        if (searched) {
                            "Searching for \"$query\" in $searchApp."
                        } else if (!appControlSkill.isServiceActive()) {
                            "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility."
                        } else {
                            "Could not find a search field in $searchApp."
                        }
                    }
                }
                // Standard typing into active EditText (no automatic IME enter)
                else {
                    val textToType = extractTextToType(lower)
                    if (!appControlSkill.isServiceActive()) {
                        "⚠️ Accessibility Service not enabled."
                    } else {
                        val success = appControlSkill.findAndType(null, textToType, submitIme = false)
                        if (success) "Typed: \"$textToType\"" else "Could not find a text field to type into."
                    }
                }
            }

            // ── SWIPE ─────────────────────────────────────────────
            Intent.SWIPE -> {
                stateMachine.setState(AIState.EXECUTING, "SWIPING...")
                if (!appControlSkill.isServiceActive()) {
                    "⚠️ Accessibility Service not enabled."
                } else {
                    val direction = when {
                        lower.contains("up") -> "up"
                        lower.contains("down") -> "down"
                        lower.contains("left") -> "left"
                        lower.contains("right") -> "right"
                        else -> "up"
                    }
                    val success = when (direction) {
                        "up" -> appControlSkill.swipeUp()
                        "down" -> appControlSkill.swipeDown()
                        "left" -> appControlSkill.swipeLeft()
                        "right" -> appControlSkill.swipeRight()
                        else -> appControlSkill.swipeUp()
                    }
                    if (success) "Swiped $direction." else "Swipe failed."
                }
            }

            // ── SCROLL (supports count, interval, and timed loops) ───
            Intent.SCROLL -> {
                stateMachine.setState(AIState.EXECUTING, "SCROLLING...")
                if (!appControlSkill.isServiceActive()) {
                    "⚠️ Accessibility Service not enabled."
                } else {
                    val scrollUp = lower.contains("up") || lower.contains("top") || lower.contains("वर") || lower.contains("ऊपर")
                    val repeatCount = extractScrollCount(lower)
                    val intervalMs = extractScrollIntervalMs(lower, hasCount = repeatCount > 0)
                    val durationMs = if (repeatCount > 0) 0L else extractDurationMs(lower)
                    val scrollEpoch = executionEpoch.get()

                    if (repeatCount > 0) {
                        for (i in 0 until repeatCount) {
                            checkNotCancelled(scrollEpoch)
                            stateMachine.setState(AIState.EXECUTING, "SCROLLING ${i + 1}/$repeatCount...")
                            val ok = if (scrollUp) appControlSkill.swipeDown() else appControlSkill.swipeUp()
                            if (!ok && i == 0) {
                                return "Scroll failed."
                            }
                            if (i < repeatCount - 1) {
                                kotlinx.coroutines.delay(intervalMs)
                                checkNotCancelled(scrollEpoch)
                            }
                        }
                        val dirLabel = if (scrollUp) "up" else "down"
                        val gapLabel = if (intervalMs % 1000L == 0L) "${intervalMs / 1000L}s" else "${intervalMs}ms"
                        "Finished scrolling $dirLabel $repeatCount times (every $gapLabel)."
                    } else if (durationMs > 0) {
                        val endTime = System.currentTimeMillis() + durationMs
                        while (System.currentTimeMillis() < endTime) {
                            checkNotCancelled(scrollEpoch)
                            if (scrollUp) appControlSkill.swipeDown() else appControlSkill.swipeUp()
                            kotlinx.coroutines.delay(intervalMs)
                        }
                        "Finished scrolling."
                    } else {
                        val success = if (scrollUp) appControlSkill.swipeDown() else appControlSkill.swipeUp()
                        if (success) "Scrolled ${if (scrollUp) "up" else "down"}." else "Scroll failed."
                    }
                }
            }

            // ── SCREENSHOT ────────────────────────────────────────
            Intent.SCREENSHOT -> {
                stateMachine.setState(AIState.EXECUTING, "TAKING SCREENSHOT...")
                if (!appControlSkill.isServiceActive()) {
                    "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility."
                } else {
                    val saved = appControlSkill.captureAndSaveScreenshot()
                    if (saved) "Screenshot saved, sir." else "Failed to capture screenshot."
                }
            }

            // ── READ SCREEN ───────────────────────────────────────
            Intent.READ_SCREEN -> {
                stateMachine.setState(AIState.EXECUTING, "READING SCREEN...")
                if (!appControlSkill.isServiceActive()) "⚠️ Accessibility Service not enabled."
                else "📱 Screen Content:\n${appControlSkill.readScreen()}"
            }

            // ── SCRAPE WEBPAGE ────────────────────────────────────
            Intent.SCRAPE_PAGE -> {
                stateMachine.setState(AIState.EXECUTING, "SCRAPING WEBSITE...")
                performWebScrape()
            }

            // ── MAKE PDF ──────────────────────────────────────────
            Intent.MAKE_PDF -> {
                stateMachine.setState(AIState.EXECUTING, "GENERATING PDF...")
                performMakePdf()
            }

            // ── INSTALL APP ───────────────────────────────────────
            Intent.INSTALL_APP -> {
                stateMachine.setState(AIState.EXECUTING, "OPENING PLAY STORE...")
                val appName = lower.replace(Regex("\\b(install|download|the|app|please)\\b"), "").trim()
                if (appName.isBlank()) "Please specify an app name."
                else {
                    val success = appControlSkill.installApp(appName)
                    if (success) "Opening Play Store for \"$appName\"." else "Could not open Play Store."
                }
            }

            // ── UNINSTALL APP ─────────────────────────────────────
            Intent.UNINSTALL_APP -> {
                stateMachine.setState(AIState.EXECUTING, "UNINSTALLING...")
                val appName = lower.replace(Regex("\\b(uninstall|remove|delete|the|app|please)\\b"), "").trim()
                if (appName.isBlank()) "Please specify an app name."
                else {
                    val success = appControlSkill.uninstallApp(appName)
                    if (success) "Uninstall prompt for \"$appName\"." else "Could not find \"$appName\"."
                }
            }

            // ── MEDIA CONTROL ─────────────────────────────────────
            Intent.MEDIA_CONTROL -> {
                stateMachine.setState(AIState.EXECUTING, "MEDIA CONTROL...")
                appControlSkill.controlMediaPlaybackOnScreen(lower)
                    ?: deviceControlSkill.mediaControl(lower)
            }

            // ── VOLUME CONTROL ────────────────────────────────────
            Intent.VOLUME_CONTROL -> {
                stateMachine.setState(AIState.EXECUTING, "ADJUSTING VOLUME...")
                deviceControlSkill.setVolume(lower)
            }

            // ── BRIGHTNESS ────────────────────────────────────────
            Intent.BRIGHTNESS -> {
                stateMachine.setState(AIState.EXECUTING, "ADJUSTING BRIGHTNESS...")
                deviceControlSkill.setBrightness(lower)
            }

            // ── TOGGLE SETTING (on-screen switch OR Android setting) ─
            Intent.TOGGLE_SETTING -> {
                stateMachine.setState(AIState.EXECUTING, "TOGGLING SETTING...")
                val desiredOn = when {
                    lower.matches(Regex(".*\\b(on|enable|activate)\\b.*")) -> true
                    lower.matches(Regex(".*\\b(off|disable|deactivate)\\b.*")) -> false
                    else -> null
                }
                val settingHint = lower
                    .replace(Regex("\\b(turn|toggle|enable|disable|switch|on|off|the|please)\\b"), " ")
                    .replace(Regex("\\s+"), " ")
                    .trim()

                // Toggle immediately if the switch is already on screen (excluding flashlight hardware LED)
                if (!lower.contains("flashlight") && !lower.contains("torch") &&
                    appControlSkill.isServiceActive() && settingHint.isNotBlank() &&
                    appControlSkill.getLiveExternalAppName() != null &&
                    appControlSkill.toggleSettingSwitchOnScreen(settingHint, desiredOn)
                ) {
                    val verb = when (desiredOn) {
                        true -> "Turned on"
                        false -> "Turned off"
                        null -> "Toggled"
                    }
                    "$verb $settingHint."
                } else {
                    val deviceRes = deviceControlSkill.toggleSetting(lower)
                    if (deviceRes.startsWith("Opening ", ignoreCase = true) &&
                        appControlSkill.isServiceActive() && settingHint.isNotBlank()
                    ) {
                        kotlinx.coroutines.delay(1150L)
                        if (appControlSkill.toggleSettingSwitchOnScreen(settingHint, desiredOn)) {
                            val verb = when (desiredOn) {
                                true -> "Turned on"
                                false -> "Turned off"
                                null -> "Toggled"
                            }
                            "$verb $settingHint."
                        } else {
                            deviceRes
                        }
                    } else {
                        deviceRes
                    }
                }
            }

            // ── ALARM / TIMER ─────────────────────────────────────
            Intent.ALARM_TIMER -> {
                stateMachine.setState(AIState.EXECUTING, "SETTING ALARM/TIMER...")
                deviceControlSkill.setAlarm(lower)
            }

            // ── TAKE PHOTO / VIDEO ────────────────────────────────
            Intent.TAKE_PHOTO -> {
                stateMachine.setState(AIState.EXECUTING, "OPENING CAMERA...")
                deviceControlSkill.openCamera(lower)
            }

            // ── SHARE ─────────────────────────────────────────────
            Intent.SHARE -> {
                stateMachine.setState(AIState.EXECUTING, "SHARING...")
                val extApp = if (appControlSkill.isServiceActive()) appControlSkill.getLiveExternalAppName() else null
                if (extApp != null && lower.matches(Regex("^share(?:\\s+(?:this|it|video|post|song|link|page))?$"))) {
                    val tappedShare = appControlSkill.tapMatchingElement("share", minScore = 0.55)
                    if (tappedShare != null) {
                        "Opened share menu in $extApp."
                    } else {
                        deviceControlSkill.shareText("Shared from Sutra")
                    }
                } else {
                    val textToShare = lower.replace(Regex("\\b(share|this|it|please)\\b"), "").trim()
                    if (textToShare.isBlank()) deviceControlSkill.shareText("Shared from Sutra")
                    else deviceControlSkill.shareText(textToShare)
                }
            }

            // ── READ NOTIFICATIONS ────────────────────────────────
            Intent.READ_NOTIFICATIONS -> {
                stateMachine.setState(AIState.EXECUTING, "READING NOTIFICATIONS...")
                "🔔 Recent Notifications:\n${NeuralNotificationListener.getFormattedNotifications()}"
            }

            // ── SENSOR DATA ───────────────────────────────────────
            Intent.SENSOR_DATA -> {
                stateMachine.setState(AIState.EXECUTING, "READING SENSORS...")
                sensorSkill.getSensorData()
            }

            // ── VISION ANALYZE ────────────────────────────────────
            Intent.VISION_ANALYZE -> {
                stateMachine.setState(AIState.EXECUTING, "ANALYZING VISUAL DATA...")
                if (appControlSkill.isServiceActive()) {
                    try {
                        val bitmap = suspendCancellableCoroutine<android.graphics.Bitmap?> { cont ->
                            appControlSkill.takeScreenshot { bmp -> cont.resume(bmp) }
                        }
                        if (bitmap != null) {
                            val objects = visionEngine.analyzeObjects(bitmap)
                            val text = visionEngine.readText(bitmap)
                            val faces = visionEngine.analyzeFaces(bitmap)
                            val sb = StringBuilder("👁️ Visual Analysis:\n")
                            if (objects.isNotEmpty()) sb.appendLine("Objects: ${objects.joinToString { it.labels.joinToString { l -> l.text } }}")
                            if (text?.text?.isNotEmpty() == true) sb.appendLine("Text: ${text.text.take(500)}")
                            if (faces.isNotEmpty()) sb.appendLine("Faces: ${faces.size}")
                            sb.toString()
                        } else "Could not capture screen for analysis."
                    } catch (_: Exception) { "Visual analysis failed. Try Camera Quick Action." }
                } else "Enable Accessibility Service for visual analysis."
            }

            // ── TRADING ───────────────────────────────────────────
            Intent.TRADING -> {
                stateMachine.setState(AIState.EXECUTING, "ACCESSING TERMINAL...")
                "Trading Terminal is online. Navigate to the Trading screen."
            }

            // ── MEMORY RECALL ─────────────────────────────────────
            Intent.MEMORY_RECALL -> {
                if (lower.contains("remember")) {
                    val fact = lower.replace("remember that", "").replace("remember", "").trim()
                    memoryRepository.storeMemory(fact)
                    "Memory stored: $fact."
                } else {
                    "I remember: " + memoryRepository.searchContext(input)
                }
            }

            // ── AUTONOMOUS CALL ──────────────────────────────────
            Intent.AUTONOMOUS_CALL -> {
                stateMachine.setState(AIState.EXECUTING, "AUTONOMOUS CALL STARTING...")
                handleAutonomousCall(lower)
            }

            // ── AUTO-ANSWER TOGGLE ───────────────────────────────
            Intent.AUTO_ANSWER_TOGGLE -> {
                val isDisable = lower.contains("stop") || lower.contains("disable") || lower.contains("turn off") || lower.contains("don't")
                if (isDisable) {
                    autonomousCallSkill.setAutoAnswerEnabled(false)
                } else {
                    autonomousCallSkill.setAutoAnswerEnabled(
                        enabled = true,
                        purpose = "Answer calls on behalf of ${lower.substringAfter("behalf of").trim().ifBlank { "the user" }}",
                        onUpdate = { update ->
                            android.util.Log.d("NeuralAgent", "AutoAnswer: $update")
                        },
                        onComplete = { summary ->
                            android.util.Log.d("NeuralAgent", "AutoAnswer complete: ${summary.take(200)}")
                        }
                    )
                }
            }

            // ── ACCEPT INCOMING CALL ─────────────────────────────
            Intent.ACCEPT_CALL -> {
                stateMachine.setState(AIState.EXECUTING, "ANSWERING CALL...")
                // Answer the ringing call and start autonomous conversation
                try {
                    val telecomManager = context.getSystemService(Context.TELECOM_SERVICE) as? android.telecom.TelecomManager
                    telecomManager?.acceptRingingCall()
                    delay(2000) // Wait for call to connect

                    // Enable speakerphone
                    val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
                    audioManager.isSpeakerphoneOn = true
                    val maxVol = audioManager.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
                    audioManager.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, maxVol, 0)

                    // Start autonomous conversation on the active call
                    autonomousCallSkill.startConversationOnActiveCall(
                        callerName = "Incoming Caller",
                        purpose = "Answer the call and assist the caller on behalf of the user",
                        onUpdate = { update ->
                            android.util.Log.d("NeuralAgent", "AcceptCall: $update")
                        },
                        onComplete = { summary ->
                            android.util.Log.d("NeuralAgent", "AcceptCall complete: ${summary.take(200)}")
                        }
                    )
                } catch (e: Exception) {
                    "❌ Failed to answer the call: ${e.message}"
                }
            }

            // ── SYSTEM CONTROL ────────────────────────────────────
            Intent.SYSTEM_CONTROL -> {
                stateMachine.setState(AIState.EXECUTING, "SYSTEM ACTION...")
                handleSystemControl(lower)
            }
        }
    }

    // ==========================================
    // HELPER FUNCTIONS
    // ==========================================

    // ==========================================
    // REAL-TIME SCREEN AWARENESS AGENT LOOP
    // ==========================================

    private fun isConversationalQuery(lower: String): Boolean {
        val trimmed = lower.trim()
        if (trimmed in setOf("hi", "hello", "hey", "good morning", "good evening", "good afternoon", "thanks", "thank you", "bye")) {
            return true
        }
        val questionPrefix = trimmed.matches(
            Regex("^(who is|who was|what is|what are|when is|when was|where is|why is|why does|how does|how do|tell me a joke|write a|explain)\\b.*")
        )
        val refsScreen = trimmed.matches(Regex(".*\\b(screen|this|here|button|page|tab|video|song|card|app|switch|list|menu)\\b.*"))
        return questionPrefix && !refsScreen
    }

    private fun shouldUseScreenAgent(lower: String, snapshot: ScreenSnapshot): Boolean {
        if (isConversationalQuery(lower)) return false
        val hasActionCue = lower.matches(
            Regex(".*\\b(click|tap|press|open|play|watch|select|choose|like|dislike|subscribe|follow|skip|mute|unmute|captions|turn|enable|disable|toggle|scroll|find|search|fill|type|reply|comment|share|save|download|shop|add|buy|order|book|clear|close|dismiss|back|next|previous|delete|remove|allow|deny|ok|cancel|check|switch|set|go)\\b.*")
        )
        if (hasActionCue) return true
        // Also run if user text matches a visible clickable item on screen
        val quickMatch = ScreenActionMatcher.findBestMatchingElement(snapshot, lower, clickableOnly = true)
        return quickMatch != null && quickMatch.second >= 0.52
    }

    private fun isCrossAppAutomationRequest(lower: String): Boolean {
        if (isConversationalQuery(lower)) return false
        val mentionsAppOrUi = lower.matches(
            Regex(".*\\b(in|on|from|using|via)\\s+(youtube|instagram|whatsapp|telegram|messenger|snapchat|discord|messages|spotify|chrome|settings|gmail|maps|play\\s*store|amazon|flipkart|swiggy|zomato|uber|files|gallery|camera|contacts|clock|calendar|phone)\\b.*")
        ) || lower.matches(
            Regex(".*\\b(settings|battery|storage|notifications|screen|popup|emails?|chats?|orders?|downloads?|tabs?|captions?|hotspot)\\b.*")
        )
        val hasVerb = lower.matches(
            Regex(".*\\b(open|go|find|check|turn|enable|disable|toggle|delete|reply|send|order|book|download|search|scroll|click|tap|select|change|set)\\b.*")
        )
        return mentionsAppOrUi && hasVerb
    }

    private suspend fun executeScreenAwareGoal(
        goal: String,
        initialSnapshot: ScreenSnapshot,
        onStepUpdate: ((List<AssistantTaskStep>) -> Unit)? = null
    ): String {
        val lower = goal.lowercase().trim()

        // Tier 1: Deterministic single-tap when element is already clearly visible on an external screen
        if (initialSnapshot.packageName != "com.neuralai.agent" && initialSnapshot.elements.isNotEmpty()) {
            val isCompoundOrDeep = lower.contains(" and ") ||
                lower.contains(" then ") ||
                lower.contains(" until ") ||
                lower.contains(" fill ") ||
                lower.contains(" reply ") ||
                lower.contains(" comment ") ||
                lower.contains(" check ")
            if (!isCompoundOrDeep) {
                val directMatch = ScreenActionMatcher.findBestMatchingElement(initialSnapshot, lower, clickableOnly = true)
                if (directMatch != null && directMatch.second >= 0.62) {
                    val el = directMatch.first
                    if (appControlSkill.performElementAction(initialSnapshot, el.id, "click")) {
                        return "Selected \"${el.label.ifBlank { el.role }}\" in ${initialSnapshot.appName}."
                    }
                }
            }
        }

        // Tier 2: Universal up-to-8-step Blind-Mode Screen JSON + Vision OCR autonomous mobile agent
        stateMachine.setState(AIState.EXECUTING, "READING LIVE SCREEN...")
        val plannerPrompt = """
            You are Sutra's autonomous Android agent. You control ANY app or phone setting via real-time Accessibility Screen JSON.
            Choose ONE next action as strict single-line JSON only:
            {"action":"click","id":0}
            {"action":"click_text","text":"..."}
            {"action":"long_click","id":0}
            {"action":"type","id":0,"text":"...","submit":true}
            {"action":"scroll_down"}
            {"action":"scroll_up"}
            {"action":"swipe_left"}
            {"action":"swipe_right"}
            {"action":"tap_xy","x":0.5,"y":0.5}
            {"action":"open_app","app":"..."}
            {"action":"system","cmd":"back|home|notifications|screenshot|volume_up|volume_down|flashlight_on|flashlight_off"}
            {"action":"whatsapp","contact":"...","text":"..."}
            {"action":"wait"}
            {"action":"done","reply":"..."}
            {"action":"fail","reply":"..."}
            Rules: Use element ids present in Screen JSON (or open_app if starting from Sutra/Home). When complete, return {"action":"done","reply":"..."}. No markdown.
        """.trimIndent()

        val completedSteps = mutableListOf<AssistantTaskStep>()
        val actionHistory = mutableListOf<String>()
        var latestSnap = initialSnapshot
        var prevScreenSignature = ""
        var staleHint = ""

        fun emitProgress(activeLabel: String) {
            val list = completedSteps.toList() + AssistantTaskStep(
                id = "dyn_${completedSteps.size}",
                label = activeLabel.take(64),
                agentName = "Vayu",
                state = TaskStepState.ACTIVE
            )
            onStepUpdate?.invoke(list)
        }

        for (step in 0 until 8) {
            if (executionCancelled || !currentCoroutineContext().isActive) {
                throw CancellationException("Execution cancelled by user")
            }
            latestSnap = appControlSkill.captureRichScreenSnapshot(visionEngine) ?: latestSnap
            if (executionCancelled || !currentCoroutineContext().isActive) {
                throw CancellationException("Execution cancelled by user")
            }
            val screenJson = latestSnap.toJson(maxElements = 36, compactForSmallLlm = true)
            val screenSig = "${latestSnap.packageName}:${latestSnap.elements.take(12).joinToString("|") { it.label }}"

            emitProgress("Inspecting ${latestSnap.appName} (step ${step + 1})")
            val userMsg = buildString {
                appendLine("Goal: \"$goal\"")
                if (actionHistory.isNotEmpty()) {
                    appendLine("History: ${actionHistory.takeLast(5).joinToString(" -> ")}")
                }
                if (staleHint.isNotBlank()) {
                    appendLine("Hint: $staleHint")
                }
                append("Screen JSON: ")
                append(screenJson)
            }

            stateMachine.setState(AIState.THINKING, "PLANNING SCREEN STEP ${step + 1}...")
            val rawReply = ollamaClient.chat(
                model = "",
                systemPrompt = plannerPrompt,
                userMessage = userMsg,
                agentId = "screen_agent"
            )
            if (executionCancelled || !currentCoroutineContext().isActive) {
                throw CancellationException("Execution cancelled by user")
            }

            if (isFailureResult(rawReply)) {
                return rawReply
            }

            val jsonObj = extractJsonObject(rawReply)
                ?: return if (lower.matches(Regex("^(what|which|how|who|read|tell|describe).*"))) {
                    rawReply
                } else {
                    "Could not plan screen action for \"$goal\" in ${latestSnap.appName}."
                }

            val action = jsonObj.optString("action", "").lowercase().trim()
            val targetId = jsonObj.optInt("id", -1)
            val replyText = jsonObj.optString("reply", "").trim()
            staleHint = ""

            val stepDescription = when (action) {
                "done" -> return replyText.ifBlank { "Done in ${latestSnap.appName}." }
                "fail" -> return "Could not complete: ${replyText.ifBlank { "target unavailable on screen." }}"
                "click" -> {
                    val elLabel = latestSnap.elements.firstOrNull { it.id == targetId }?.label?.ifBlank { "#$targetId" } ?: "#$targetId"
                    if (targetId < 0 || !appControlSkill.performElementAction(latestSnap, targetId, "click")) {
                        return "Could not click \"$elLabel\" in ${latestSnap.appName}."
                    }
                    "Clicked '$elLabel'"
                }
                "click_text" -> {
                    val txt = jsonObj.optString("text", "").trim()
                    val matched = appControlSkill.tapMatchingElement(txt, minScore = 0.45)
                    if (matched == null && !appControlSkill.tapOnScreen(txt)) {
                        return "Could not find \"$txt\" on ${latestSnap.appName} screen."
                    }
                    "Clicked '${matched?.label?.ifBlank { txt } ?: txt}'"
                }
                "long_click" -> {
                    val elLabel = latestSnap.elements.firstOrNull { it.id == targetId }?.label?.ifBlank { "#$targetId" } ?: "#$targetId"
                    if (targetId < 0 || !appControlSkill.performElementAction(latestSnap, targetId, "long_click")) {
                        return "Could not long-press \"$elLabel\"."
                    }
                    "Long-pressed '$elLabel'"
                }
                "type" -> {
                    val textToType = jsonObj.optString("text", "")
                    val submitIme = jsonObj.optBoolean("submit", true)
                    val typed = if (targetId >= 0) {
                        appControlSkill.performElementAction(latestSnap, targetId, "type", textToType, submitIme)
                    } else {
                        appControlSkill.findAndType(null, textToType)
                    }
                    if (!typed) {
                        return "Could not type into ${latestSnap.appName}."
                    }
                    "Typed '$textToType'"
                }
                "scroll_down" -> {
                    appControlSkill.swipeUp()
                    "Scrolled down"
                }
                "scroll_up" -> {
                    appControlSkill.swipeDown()
                    "Scrolled up"
                }
                "swipe_left" -> {
                    appControlSkill.swipeLeft()
                    "Swiped left"
                }
                "swipe_right" -> {
                    appControlSkill.swipeRight()
                    "Swiped right"
                }
                "tap_xy" -> {
                    val x = jsonObj.optDouble("x", 0.5).toFloat()
                    val y = jsonObj.optDouble("y", 0.5).toFloat()
                    if (!appControlSkill.tapNormalized(x, y)) {
                        return "Could not tap coordinates on screen."
                    }
                    "Tapped screen (${(x * 100).toInt()}%, ${(y * 100).toInt()}%)"
                }
                "open_app" -> {
                    val app = jsonObj.optString("app", "").trim()
                    if (app.isBlank() || !appControlSkill.launchApp(app)) {
                        return "Could not open app \"$app\"."
                    }
                    "Opened $app"
                }
                "system" -> {
                    val cmd = jsonObj.optString("cmd", "").lowercase().trim()
                    when (cmd) {
                        "back" -> appControlSkill.goBack()
                        "home" -> appControlSkill.goHome()
                        "notifications" -> appControlSkill.openNotifications()
                        "screenshot" -> appControlSkill.captureAndSaveScreenshot()
                        "volume_up" -> deviceControlSkill.setVolume("volume up")
                        "volume_down" -> deviceControlSkill.setVolume("volume down")
                        "flashlight_on" -> deviceControlSkill.setFlashlight(true)
                        "flashlight_off" -> deviceControlSkill.setFlashlight(false)
                        else -> return "Unsupported system command \"$cmd\"."
                    }
                    "System: $cmd"
                }
                "whatsapp" -> {
                    val contact = jsonObj.optString("contact", "").trim()
                    val msg = jsonObj.optString("text", "").trim()
                    val waRes = phoneSkill.sendWhatsAppMessage(contact, msg)
                    if (isFailureResult(waRes)) return waRes
                    "WhatsApp to $contact"
                }
                "wait" -> {
                    kotlinx.coroutines.delay(1200L)
                    "Waited for UI"
                }
                else -> return "Could not execute unsupported screen action \"$action\"."
            }

            actionHistory.add(stepDescription)
            completedSteps.add(
                AssistantTaskStep(
                    id = "dyn_${completedSteps.size}",
                    label = stepDescription.take(64),
                    agentName = "Vayu",
                    state = TaskStepState.DONE
                )
            )
            onStepUpdate?.invoke(completedSteps.toList())

            val waitMs = when (action) {
                "open_app" -> 1900L
                "type" -> 1150L
                "wait" -> 200L
                else -> 1100L
            }
            kotlinx.coroutines.delay(waitMs)
            if (executionCancelled || !currentCoroutineContext().isActive) {
                throw CancellationException("Execution cancelled by user")
            }

            if (screenSig == prevScreenSignature && action in setOf("click", "click_text")) {
                staleHint = "Screen barely changed after $stepDescription; try scroll_down, back, or a different element id."
            }
            prevScreenSignature = screenSig
        }

        return "Completed ${actionHistory.size} steps in ${latestSnap.appName}: ${actionHistory.joinToString(" -> ")}."
    }

    private fun extractJsonObject(raw: String): JSONObject? {
        val start = raw.indexOf('{')
        val end = raw.lastIndexOf('}')
        if (start == -1 || end <= start) return null
        return try {
            JSONObject(raw.substring(start, end + 1))
        } catch (_: Exception) {
            null
        }
    }

    private fun extractOrdinalResultIndex(lower: String): Int? {
        val cleaned = lower.trim()
        val barePlayTarget = cleaned.matches(
            Regex("^(?:now\\s+)?(?:play|open|watch|start)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:video|song|track|result|clip|reel|short|one|it)$")
        ) || cleaned == "play"
        if (barePlayTarget) return 0

        val hasResultNoun = lower.matches(
            Regex(".*\\b(song|video|track|result|link|item|option|one|reel|short|music|mix|card|clip)\\b.*")
        )
        val ordinalIndex = when {
            lower.matches(Regex(".*\\b(first|1st|top)\\b.*")) -> 0
            lower.matches(Regex(".*\\b(second|2nd)\\b.*")) -> 1
            lower.matches(Regex(".*\\b(third|3rd)\\b.*")) -> 2
            lower.matches(Regex(".*\\b(fourth|4th)\\b.*")) -> 3
            else -> null
        } ?: return null
        val endsWithOrdinal = cleaned.matches(
            Regex(".*\\b(play|open|click|tap|select|choose|watch|start)\\b.*\\b(first|1st|second|2nd|third|3rd|fourth|4th|top)$")
        )
        return if (hasResultNoun || endsWithOrdinal) ordinalIndex else null
    }

    private fun parseCrossAppMessageCommand(rawInput: String, defaultApp: String?): Triple<String?, String, String> {
        val explicitApp = appControlSkill.findExplicitAppMention(rawInput)
        val resolvedApp = explicitApp ?: defaultApp
        val strippedApp = explicitApp?.let { app ->
            Regex("\\b(?:on|in|via|using|from)\\s+${Regex.escape(app)}\\b", RegexOption.IGNORE_CASE)
                .replace(
                    rawInput.replace(Regex("\\bwhats\\s+app\\b", RegexOption.IGNORE_CASE), "whatsapp"),
                    " "
                )
        } ?: rawInput
        val (contact, msg) = parseWhatsAppCommand(strippedApp)
        return Triple(resolvedApp, contact, msg)
    }

    private fun parseWhatsAppCommand(rawInput: String): Pair<String, String> {
        val normalized = rawInput.trim()
            .replace(Regex("\\bwhats\\s+app\\b", RegexOption.IGNORE_CASE), "whatsapp")
            .replace(Regex("\\bmassage\\b", RegexOption.IGNORE_CASE), "message")
            .replace(Regex("\\b(?:on|in|via|using|from)\\s+whatsapp\\b", RegexOption.IGNORE_CASE), " ")
            .replace(Regex("\\s+"), " ")
            .trim()

        val cleanMessageBody = { raw: String ->
            raw.replace(Regex("^(?:send|write|dm|pm|ping|whatsapp|please|can you|could you)\\b", RegexOption.IGNORE_CASE), "")
                .trim()
                .replace(Regex("^(?:a\\s+)?(?:message|text|sms|msg|dm)\\b", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\b(?:a\\s+)?(?:message|text|sms|msg|dm)$", RegexOption.IGNORE_CASE), "")
                .replace(Regex("^[:,-]\\s*"), "")
                .replace(Regex("\\s+"), " ")
                .trim()
        }
        val cleanContactName = { raw: String ->
            raw.replace(Regex("^(?:to|the|whatsapp)\\b", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\b(?:on whatsapp|whatsapp|please|for me)$", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\s+"), " ")
                .trim()
        }

        val toSplit = Regex("\\s+to\\s+", RegexOption.IGNORE_CASE).split(normalized, limit = 2)
        if (toSplit.size == 2) {
            val beforeTo = toSplit[0].trim()
            val afterTo = toSplit[1].trim()
            val afterWithBody = Regex("^(.+?)\\s+(?:saying|message|text|that|:)\\s+(.+)$", RegexOption.IGNORE_CASE)
                .find(afterTo)
            return if (afterWithBody != null) {
                val contact = cleanContactName(afterWithBody.groupValues[1])
                val inlineMsg = cleanMessageBody(beforeTo)
                val body = inlineMsg.ifBlank { cleanMessageBody(afterWithBody.groupValues[2]) }
                contact to body
            } else {
                cleanContactName(afterTo) to cleanMessageBody(beforeTo)
            }
        }

        val explicitSep = Regex(
            "^(?:whatsapp|send|message|dm|pm|text|ping)\\s+([^:]+?)\\s+(?:saying|about|that|:)\\s+(.+)$",
            RegexOption.IGNORE_CASE
        ).find(normalized)
        if (explicitSep != null) {
            return cleanContactName(explicitSep.groupValues[1]) to cleanMessageBody(explicitSep.groupValues[2])
        }

        val compact = Regex("^(?:whatsapp|message|dm|pm|text|ping)\\s+(\\S+)\\s+(.+)$", RegexOption.IGNORE_CASE)
            .find(normalized)
        if (compact != null) {
            return cleanContactName(compact.groupValues[1]) to cleanMessageBody(compact.groupValues[2])
        }

        val contactOnly = Regex("^(?:whatsapp|message|dm|pm|ping)\\s+(\\S+)$", RegexOption.IGNORE_CASE)
            .find(normalized)
        if (contactOnly != null) {
            return cleanContactName(contactOnly.groupValues[1]) to ""
        }

        val artifactSendMatch = Regex("^(?:send|share|deliver|forward)\\s+(\\S+)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:pdf|report|file|document)\\b.*$", RegexOption.IGNORE_CASE)
            .find(normalized)
        if (artifactSendMatch != null) {
            return cleanContactName(artifactSendMatch.groupValues[1]) to ""
        }

        return "" to cleanMessageBody(normalized)
    }

    private suspend fun performWebScrape(): String {
        val rawUrl = if (appControlSkill.isServiceActive()) appControlSkill.extractCurrentBrowserUrl() else null
        val isSearchEngineSerp = rawUrl != null && (
            rawUrl.contains("google.com/search", ignoreCase = true) ||
                rawUrl.contains("duckduckgo.com/?", ignoreCase = true) ||
                rawUrl.contains("bing.com/search", ignoreCase = true)
            )

        val httpPage = if (!rawUrl.isNullOrBlank() && !isSearchEngineSerp) {
            webSearchSkill.scrapePage(rawUrl)
        } else {
            null
        }

        val liveScreenText = if (appControlSkill.isServiceActive()) {
            appControlSkill.extractFullScreenText(maxScrolls = 2)
        } else {
            ""
        }

        val fallbackSearchPage = if (httpPage == null && liveScreenText.length < 300 && !lastSearchQuery.isNullOrBlank()) {
            val top = webSearchSkill.search(lastSearchQuery!!).firstOrNull()
            if (top != null) webSearchSkill.scrapePage(top.url) else null
        } else {
            null
        }

        val chosenTitle = httpPage?.title
            ?: fallbackSearchPage?.title
            ?: lastSearchQuery?.replaceFirstChar { it.titlecase() }
            ?: "Web Extract"
        val chosenUrl = httpPage?.url ?: fallbackSearchPage?.url ?: rawUrl
        val chosenBody = when {
            httpPage != null && httpPage.text.length >= 250 -> httpPage.text
            liveScreenText.length >= 160 -> liveScreenText
            fallbackSearchPage != null -> fallbackSearchPage.text
            else -> httpPage?.text ?: liveScreenText
        }.trim()

        if (chosenBody.isBlank()) {
            return "Could not scrape readable content from the current website."
        }

        lastScrapedTitle = chosenTitle
        lastScrapedUrl = chosenUrl
        lastScrapedContent = chosenBody
        return "Scraped \"$chosenTitle\" (${chosenBody.length} chars)."
    }

    private suspend fun performMakePdf(): String {
        if (lastScrapedContent.isNullOrBlank()) {
            val scrapeRes = performWebScrape()
            if (lastScrapedContent.isNullOrBlank()) {
                return "Could not create PDF: $scrapeRes"
            }
        }
        val title = lastScrapedTitle?.ifBlank { null }
            ?: lastSearchQuery?.replaceFirstChar { it.titlecase() }
            ?: "Web Report"
        val pdfFile = documentPdfSkill.createPdfReport(
            title = title,
            sourceUrl = lastScrapedUrl,
            bodyText = lastScrapedContent.orEmpty()
        ) ?: return "Failed to generate PDF document."

        lastGeneratedPdfFile = pdfFile
        return "Created PDF \"${pdfFile.name}\"."
    }

    private fun extractAppName(input: String): String {
        val cleanInput = input.trim()
            .replace(Regex("^(?:hey|hi|hello|please|kindly|can you|could you|now|just)\\s+", RegexOption.IGNORE_CASE), "")
            .trim()
        // Indic / Marathi / Hinglish SOV pattern: "<app> open kar / kholo / ughad / chalu kar / उघड / सुरू कर"
        val sovMatch = Regex(
            "^(.+?)\\s+(?:open\\s+(?:kar|karo|kara|kijiye)|kholo|khol|kholiye|ughad|ughada|chalu\\s+(?:kar|karo|kara)|suru\\s+(?:kar|karo|kara)|उघड|उघडा|सुरू\\s*(?:कर|करा)|चालू\\s*(?:कर|करा)|खोल|खोलो|खोलिये)$",
            RegexOption.IGNORE_CASE
        ).find(cleanInput)
        if (sovMatch != null) {
            return sovMatch.groupValues[1]
                .replace(Regex("\\s+(?:app|application|vala|wala|please|bro|dude|man|यार|भाऊ)$", RegexOption.IGNORE_CASE), "")
                .trim()
        }

        val pattern = Regex(".*\\b(open|launch|start|run)\\s+(.+)", RegexOption.IGNORE_CASE)
        val match = pattern.find(cleanInput)
        return if (match != null) {
            match.groupValues[2]
                .replace(Regex("\\s+(?:kar|karo|kara|kijiye|app|application|for me|please|bro|dude|man)$", RegexOption.IGNORE_CASE), "")
                .trim()
        } else {
            cleanInput.replace(Regex("\\b(hey|hi|hello|bro|dude|neural|please|can you|could you|open|launch|start|run|the|a|an)\\b", RegexOption.IGNORE_CASE), "").trim()
        }
    }

    private fun cleanTapTarget(input: String): String {
        val trimmed = input.lowercase().trim()
        if (trimmed.matches(Regex("^(?:(?:tap|click|press|hit)\\s+)?send(?:\\s+(?:it|this|that|now|the\\s+message|message|button|icon))?$"))) {
            return "Send"
        }
        val fillerWords = listOf("section", "tab", "page", "button", "icon", "menu", "bar", "area", "panel", "option", "link", "the", "a", "an", "on", "in")
        var target = trimmed
            .replace("tap on", "").replace("click on", "").replace("press on", "")
            .replace("go to", "").replace("navigate to", "")
            .replace("tap", "").replace("click", "").replace("press", "")
            .trim()
        for (filler in fillerWords) {
            target = target.replace(Regex("\\b$filler\\b"), "").trim()
        }
        target = target.replace(Regex("\\s+"), " ").trim()
        return target.replaceFirstChar { it.uppercase() }
    }

    private fun extractTextToType(input: String): String {
        val quoted = Regex("[\"'](.+?)[\"']").find(input)
        if (quoted != null) return quoted.groupValues[1]

        val typeMatch = Regex("type\\s+(.+?)(?:\\s+(?:into|in|on)\\s+|$)").find(input)
        if (typeMatch != null) return typeMatch.groupValues[1].trim()

        val sendMatch = Regex("(?:send|write)\\s+(?:message|text|sms)?\\s*(.+?)(?:\\s+to\\s+|$)").find(input)
        if (sendMatch != null) return sendMatch.groupValues[1].trim()

        val searchMatch = Regex("search\\s+(?:for\\s+)?(.+)").find(input)
        if (searchMatch != null) return searchMatch.groupValues[1].trim()

        return input.substringAfter("type ", input).substringAfter("send ", input).trim()
    }

    private fun extractDurationMs(input: String): Long {
        val match = Regex("for\\s+(\\d+)\\s*(minute|minutes|min|mins|second|seconds|sec|secs|hour|hours|hr|hrs)").find(input)
        if (match != null) {
            val amount = match.groupValues[1].toLongOrNull() ?: 1L
            val unit = match.groupValues[2]
            return when {
                unit.startsWith("hour") || unit.startsWith("hr") -> amount * 3600 * 1000L
                unit.startsWith("min") -> amount * 60 * 1000L
                unit.startsWith("sec") -> amount * 1000L
                else -> 0L
            }
        }
        return 0L
    }

    private fun extractScrollCount(input: String): Int {
        val explicit = Regex(
            "(\\d+)\\s*(?:times?|scrolls?|swipes?|वेळा|बार|baar)\\b",
            RegexOption.IGNORE_CASE
        ).find(input)?.groupValues?.get(1)?.toIntOrNull()
        if (explicit != null && explicit > 0) return explicit.coerceAtMost(500)

        val bare = Regex(
            "\\bscroll(?:\\s+(?:up|down))?\\s+(?:for\\s+)?(\\d+)(?!\\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|ms|px|percent|%))\\b",
            RegexOption.IGNORE_CASE
        ).find(input)?.groupValues?.get(1)?.toIntOrNull()
        return if (bare != null && bare > 0) bare.coerceAtMost(500) else 0
    }

    private fun extractScrollIntervalMs(input: String, hasCount: Boolean): Long {
        val explicit = Regex(
            "(?:every|after|wait|pause|interval(?:\\s+of)?|gap(?:\\s+of)?|delay(?:\\s+of)?|have|each\\b[^\\d]{0,30})\\s+(\\d+(?:\\.\\d+)?)\\s*(seconds?|secs?|sec|minutes?|mins?|min)\\b" +
                "|(\\d+(?:\\.\\d+)?)\\s*(seconds?|secs?|sec|minutes?|mins?|min)\\s+(?:in\\s+between|between|apart|gap|delay|interval|wait|pause)\\b",
            RegexOption.IGNORE_CASE
        ).find(input)
        val numStr = explicit?.groupValues?.get(1)?.ifBlank { explicit.groupValues[3] }
        val unitStr = explicit?.groupValues?.get(2)?.ifBlank { explicit.groupValues[4] }?.lowercase()
        if (!numStr.isNullOrBlank() && !unitStr.isNullOrBlank()) {
            val v = numStr.toDoubleOrNull() ?: 0.0
            val mult = if (unitStr.startsWith("min")) 60_000.0 else 1_000.0
            return (v * mult).toLong().coerceAtLeast(300L)
        }
        if (hasCount) {
            val dur = Regex("(\\d+(?:\\.\\d+)?)\\s*(seconds?|secs?|sec|minutes?|mins?|min)\\b", RegexOption.IGNORE_CASE).find(input)
            if (dur != null) {
                val v = dur.groupValues[1].toDoubleOrNull() ?: 0.0
                val mult = if (dur.groupValues[2].lowercase().startsWith("min")) 60_000.0 else 1_000.0
                return (v * mult).toLong().coerceAtLeast(300L)
            }
            return 1500L
        }
        return 2500L
    }

    /**
     * Handle autonomous call: extract contact name/number + purpose, then start the AI call.
     */
    private suspend fun handleAutonomousCall(input: String): String {
        // Try to extract a phone number first (e.g. +919405580347)
        val phoneRegex = Regex("""(\+?\d[\d\s\-]{6,14}\d)""")
        val phoneMatch = phoneRegex.find(input)

        // Extract the purpose — everything after "and" / "to" following the contact/number
        val purposeRegex = Regex("""\b(and\s+tell|and\s+ask|and\s+say|and\s+inform|to\s+tell|to\s+ask|to\s+discuss|to\s+say|about)\b(.+)""")
        val purposeMatch = purposeRegex.find(input)
        val purpose = purposeMatch?.groupValues?.getOrNull(2)?.trim()
            ?: "General conversation on behalf of the user"

        if (phoneMatch != null) {
            // Direct phone number provided
            val phoneNumber = phoneMatch.value.replace(Regex("[\\s\\-]"), "")
            stateMachine.setState(AIState.EXECUTING, "CALLING $phoneNumber...")

            return autonomousCallSkill.startAutonomousCall(
                name = phoneNumber,
                purpose = purpose,
                onUpdate = { update ->
                    android.util.Log.d("NeuralAgent", "AutoCall: $update")
                },
                onComplete = { summary ->
                    android.util.Log.d("NeuralAgent", "AutoCall complete: ${summary.take(200)}")
                }
            )
        }

        // No phone number found — try to extract a contact name
        val cleaned = input
            .replace(Regex("\\b(call|ring|dial|phone)\\b"), " ")
            .replace(Regex("\\b(on\\s*(my|your|his|her|their)?\\s*behalf|on\\s*behalf\\s*of\\s*\\w+)\\b"), " ")
            .replace(Regex("\\b(speak\\s*for\\s*me|talk\\s*(to|for|on)\\s*(me|him|her|them)|represent\\s*me|as\\s*me)\\b"), " ")
            .replace(Regex("\\b(and\\s+tell|and\\s+ask|and\\s+say|and\\s+inform|to\\s+tell|to\\s+ask|to\\s+discuss|about)\\b.*"), " ")
            .replace(Regex("\\b(and|then|also|please|can\\s*you|could\\s*you|i\\s*want\\s*you\\s*to|that\\s*you\\s*are|calling)\\b"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()

        val contactName = cleaned.ifBlank { null }

        if (contactName.isNullOrBlank()) {
            return "❌ I couldn't determine who to call. Please say something like: \"Call John and talk on my behalf about the meeting.\""
        }

        stateMachine.setState(AIState.EXECUTING, "CALLING $contactName...")

        return autonomousCallSkill.startAutonomousCall(
            name = contactName,
            purpose = purpose,
            onUpdate = { update ->
                android.util.Log.d("NeuralAgent", "AutoCall: $update")
            },
            onComplete = { summary ->
                android.util.Log.d("NeuralAgent", "AutoCall complete: ${summary.take(200)}")
            }
        )
    }

    private suspend fun handleSystemControl(input: String): String {
        return when {
            input.contains("location") || input.contains("where am i") || input.contains("gps") -> {
                locationSkill.getLocationString()
            }
            input.contains("call") -> {
                // Extract just the phone number or contact name (stop at "and", "to", etc.)
                val phoneRegex = Regex("""(\+?\d[\d\s\-]{6,14}\d)""")
                val phoneMatch = phoneRegex.find(input)

                if (phoneMatch != null) {
                    val number = phoneMatch.value.replace(Regex("[\\s\\-]"), "")
                    phoneSkill.makeCall(number)
                    "Calling $number."
                } else {
                    // Extract contact name: text after "call" but before "and"/"to"/"about"
                    val target = input
                        .replace(Regex(".*\\bcall\\b\\s*"), "")
                        .replace(Regex("\\s*(and|to|about|on|for)\\b.*"), "")
                        .trim()
                    val contacts = phoneSkill.readContacts(target)
                    if (contacts.isNotEmpty()) {
                        val contact = contacts.first()
                        phoneSkill.makeCall(contact.phoneNumber)
                        "Calling ${contact.name}."
                    } else {
                        phoneSkill.makeCall(target)
                        "Calling $target."
                    }
                }
            }
            input.contains("send") && (input.contains("sms") || input.contains("message") || input.contains("text")) -> {
                "SMS skill ready. Format: 'send sms to [name]: [message]'."
            }
            input.contains("back") -> {
                if (appControlSkill.goBack()) "Pressed Back." else "Back failed."
            }
            input.contains("home") -> {
                if (appControlSkill.goHome()) "Home." else "Home failed."
            }
            else -> "System control: location, call, sms, back, home."
        }
    }
}
