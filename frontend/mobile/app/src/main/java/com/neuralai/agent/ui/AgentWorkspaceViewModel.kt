package com.neuralai.agent.ui

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.neuralai.agent.core.NeuralAgent
import com.neuralai.agent.core.llm.OllamaClient
import com.neuralai.agent.core.llm.SutraTurnMessage
import com.neuralai.agent.core.skills.device.DeviceControlSkill
import com.neuralai.agent.core.skills.research.WebSearchSkill
import com.neuralai.agent.services.AccessibilityControlService
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.Inet4Address
import java.net.NetworkInterface
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.inject.Inject

data class AgentConsoleMsg(
    val id: String,
    val role: String, // "user" | "agent" | "system"
    val content: String
)

data class VayuActionStep(
    val id: String,
    val label: String,
    val status: String, // "pending" | "running" | "done" | "error"
    val detail: String = ""
)

data class SetuNode(
    val id: String,
    val type: String, // "trigger" | "search" | "agent" | "action"
    val label: String,
    val subtitle: String,
    val prompt: String,
    val status: String = "idle" // "idle" | "running" | "done" | "error"
)

data class SetuLogEntry(
    val id: String,
    val time: String,
    val level: String,
    val message: String
)

data class SetuTemplate(
    val id: String,
    val name: String,
    val cron: String,
    val nodes: List<SetuNode>
)

data class VaniDraft(
    val id: String,
    val platform: String,
    val tone: String,
    val length: String,
    val style: String,
    val prompt: String,
    val content: String
)

@HiltViewModel
class AgentWorkspaceViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val ollamaClient: OllamaClient,
    private val neuralAgent: NeuralAgent,
    private val deviceControlSkill: DeviceControlSkill,
    private val webSearchSkill: WebSearchSkill
) : ViewModel() {

    private var torchEnabled = false

    // ==================== VAJRA (Cyber Security & Audit) ====================
    private val _vajraMessages = MutableStateFlow(
        listOf(
            AgentConsoleMsg(
                id = "v-init",
                role = "agent",
                content = "Vajra Security Operations initialized. Select a Quick Op below or enter a defensive audit, payload review, or reconnaissance analysis query."
            )
        )
    )
    val vajraMessages = _vajraMessages.asStateFlow()

    private val _isVajraBusy = MutableStateFlow(false)
    val isVajraBusy = _isVajraBusy.asStateFlow()

    private val _localNetSummary = MutableStateFlow("Scanning local interfaces...")
    val localNetSummary = _localNetSummary.asStateFlow()

    // ==================== VAYU (Device & Remote Control) ====================
    private val _vayuSteps = MutableStateFlow<List<VayuActionStep>>(emptyList())
    val vayuSteps = _vayuSteps.asStateFlow()

    private val _vayuMessages = MutableStateFlow(
        listOf(
            AgentConsoleMsg(
                id = "vy-init",
                role = "agent",
                content = "Vayu Device Control ready. Tap a quick hardware control or command Vayu to automate actions across apps and settings."
            )
        )
    )
    val vayuMessages = _vayuMessages.asStateFlow()

    private val _isVayuBusy = MutableStateFlow(false)
    val isVayuBusy = _isVayuBusy.asStateFlow()

    val isAccessibilityReady = AccessibilityControlService.instance

    // ==================== SETU (Workflow Builder) ====================
    val setuTemplates = listOf(
        SetuTemplate(
            id = "briefing",
            name = "Daily Briefing & Triage",
            cron = "0 9 * * 1-5",
            nodes = listOf(
                SetuNode("s1", "trigger", "Morning Schedule", "Weekdays at 09:00", "Check date and context for morning briefing."),
                SetuNode("s2", "search", "Web Intelligence", "Gather latest tech headlines", "latest AI engineering highlights"),
                SetuNode("s3", "agent", "AI Summarize", "Extract key priorities", "Summarize the context above into 4 concise morning action priorities."),
                SetuNode("s4", "action", "Briefing Ready", "Finalize execution report", "Deliver final formatted summary.")
            )
        ),
        SetuTemplate(
            id = "market",
            name = "Kubera Market Watch",
            cron = "*/30 * * * 1-5",
            nodes = listOf(
                SetuNode("m1", "trigger", "Market Pulse", "Every 30 mins (Market hours)", "Start intraday market scan."),
                SetuNode("m2", "search", "Index News Scan", "NIFTY / BTC / NASDAQ drivers", "NIFTY 50 BTC NASDAQ market movement today"),
                SetuNode("m3", "agent", "Risk Analyst", "Key support, resistance & catalysts", "Provide a structured intraday outlook and key risk levels based on the fetched context.")
            )
        ),
        SetuTemplate(
            id = "security",
            name = "Vajra Security Check",
            cron = "0 22 * * *",
            nodes = listOf(
                SetuNode("c1", "trigger", "Nightly Hygiene", "Daily at 22:00", "Begin nightly defensive audit checklist."),
                SetuNode("c2", "agent", "Hardening Audit", "Review mobile & API posture", "Generate a concise 5-point security and API hygiene checklist for mobile & local dev environments.")
            )
        )
    )

    private val _activeTemplateName = MutableStateFlow(setuTemplates.first().name)
    val activeTemplateName = _activeTemplateName.asStateFlow()

    private val _activeCron = MutableStateFlow(setuTemplates.first().cron)
    val activeCron = _activeCron.asStateFlow()

    private val _setuNodes = MutableStateFlow(setuTemplates.first().nodes)
    val setuNodes = _setuNodes.asStateFlow()

    private val _setuLogs = MutableStateFlow(
        listOf(
            SetuLogEntry("l0", nowTime(), "info", "Setu Workflow Agent initialized"),
            SetuLogEntry("l1", nowTime(), "info", "Loaded workflow: ${setuTemplates.first().name}")
        )
    )
    val setuLogs = _setuLogs.asStateFlow()

    private val _isSetuRunning = MutableStateFlow(false)
    val isSetuRunning = _isSetuRunning.asStateFlow()

    // ==================== VANI (Content & Script Studio) ====================
    private val _vaniPlatform = MutableStateFlow("Instagram")
    val vaniPlatform = _vaniPlatform.asStateFlow()

    private val _vaniTone = MutableStateFlow("Professional")
    val vaniTone = _vaniTone.asStateFlow()

    private val _vaniLength = MutableStateFlow("Medium")
    val vaniLength = _vaniLength.asStateFlow()

    private val _vaniStyle = MutableStateFlow("Engaging")
    val vaniStyle = _vaniStyle.asStateFlow()

    private val _vaniDrafts = MutableStateFlow<List<VaniDraft>>(emptyList())
    val vaniDrafts = _vaniDrafts.asStateFlow()

    private val _vaniActiveIndex = MutableStateFlow(0)
    val vaniActiveIndex = _vaniActiveIndex.asStateFlow()

    private val _isVaniGenerating = MutableStateFlow(false)
    val isVaniGenerating = _isVaniGenerating.asStateFlow()

    init {
        refreshLocalNetworkInfo()
    }

    // ==================== VAJRA METHODS ====================
    fun refreshLocalNetworkInfo() {
        viewModelScope.launch(Dispatchers.IO) {
            val info = buildString {
                try {
                    val interfaces = NetworkInterface.getNetworkInterfaces().toList()
                    val active = interfaces.filter { it.isUp && !it.isLoopback }
                    if (active.isEmpty()) {
                        append("No active external network interfaces detected.")
                    } else {
                        active.forEach { nif ->
                            val ips = nif.inetAddresses.toList()
                                .filterIsInstance<Inet4Address>()
                                .mapNotNull { it.hostAddress }
                            if (ips.isNotEmpty()) {
                                append("${nif.name}: ${ips.joinToString(", ")}  •  ")
                            }
                        }
                    }
                } catch (e: Exception) {
                    append("Network info unavailable: ${e.message}")
                }
            }.trimEnd(' ', '•')
            _localNetSummary.value = info.ifBlank { "Loopback / Offline interface" }
        }
    }

    fun sendVajraCommand(query: String) {
        val clean = query.trim()
        if (clean.isBlank() || _isVajraBusy.value) return
        _isVajraBusy.value = true
        _vajraMessages.value = _vajraMessages.value + AgentConsoleMsg("u-${System.currentTimeMillis()}", "user", clean)

        viewModelScope.launch {
            val vajraHistory = _vajraMessages.value.drop(1).dropLast(1).takeLast(8).map {
                SutraTurnMessage(role = if (it.role == "user") "user" else "assistant", content = it.content)
            }
            val reply = withContext(Dispatchers.IO) {
                ollamaClient.chat(
                    model = "",
                    systemPrompt = """
                        You are Vajra, Sutra's cybersecurity analyst and penetration-testing workbench assistant.
                        Provide structured, actionable technical security guidance, command examples, remediation advice,
                        and defensive verification steps using clean markdown. Focus strictly on authorized auditing and defense.
                    """.trimIndent(),
                    userMessage = clean,
                    agentId = "vajra",
                    history = vajraHistory
                )
            }
            _vajraMessages.value = _vajraMessages.value + AgentConsoleMsg("a-${System.currentTimeMillis()}", "agent", reply)
            _isVajraBusy.value = false
        }
    }

    fun clearVajraMessages() {
        _vajraMessages.value = listOf(
            AgentConsoleMsg("v-clr-${System.currentTimeMillis()}", "agent", "Vajra console cleared. Ready for next security query.")
        )
    }

    // ==================== VAYU METHODS ====================
    fun openAccessibilitySettings() {
        try {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    fun executeVayuQuickAction(actionId: String) {
        val outcome = when (actionId) {
            "torch" -> {
                torchEnabled = !torchEnabled
                deviceControlSkill.setFlashlight(torchEnabled)
            }
            "vol_up" -> deviceControlSkill.setVolume("up")
            "vol_down" -> deviceControlSkill.setVolume("down")
            "mute" -> deviceControlSkill.setVolume("mute")
            "wifi" -> deviceControlSkill.setWifi(true)
            "bluetooth" -> deviceControlSkill.setBluetooth(true)
            "play_pause" -> deviceControlSkill.mediaControl("pause")
            "camera" -> deviceControlSkill.openCamera("photo")
            else -> "Executed $actionId"
        }
        val ts = System.currentTimeMillis()
        _vayuSteps.value = (_vayuSteps.value + VayuActionStep("qs-$ts", actionId.replace('_', ' ').uppercase(), "done", outcome)).takeLast(12)
        _vayuMessages.value = _vayuMessages.value + AgentConsoleMsg("vy-q-$ts", "agent", outcome)
    }

    fun sendVayuGoal(goal: String) {
        val clean = goal.trim()
        if (clean.isBlank() || _isVayuBusy.value) return
        _isVayuBusy.value = true
        val ts = System.currentTimeMillis()
        _vayuMessages.value = _vayuMessages.value + AgentConsoleMsg("vy-u-$ts", "user", clean)

        val step1Id = "st1-$ts"
        val step2Id = "st2-$ts"
        _vayuSteps.value = listOf(
            VayuActionStep(step1Id, "Interpret automation goal", "running", clean),
            VayuActionStep(step2Id, "Execute on Android device", "pending", "")
        )

        viewModelScope.launch {
            delay(180)
            _vayuSteps.value = _vayuSteps.value.map {
                when (it.id) {
                    step1Id -> it.copy(status = "done", detail = "Routed via Vayu")
                    step2Id -> it.copy(status = "running", detail = "Running action...")
                    else -> it
                }
            }
            val result = withContext(Dispatchers.IO) {
                neuralAgent.processInput(clean)
            }
            _vayuSteps.value = _vayuSteps.value.map {
                if (it.id == step2Id) it.copy(status = "done", detail = result.take(120)) else it
            }
            _vayuMessages.value = _vayuMessages.value + AgentConsoleMsg("vy-a-${System.currentTimeMillis()}", "agent", result)
            _isVayuBusy.value = false
        }
    }

    fun clearVayuLogs() {
        _vayuSteps.value = emptyList()
        _vayuMessages.value = listOf(
            AgentConsoleMsg("vy-clr-${System.currentTimeMillis()}", "agent", "Vayu activity log cleared.")
        )
    }

    // ==================== SETU METHODS ====================
    fun selectSetuTemplate(template: SetuTemplate) {
        if (_isSetuRunning.value) return
        _activeTemplateName.value = template.name
        _activeCron.value = template.cron
        _setuNodes.value = template.nodes.map { it.copy(status = "idle") }
        appendSetuLog("info", "Switched workflow to '${template.name}' (${template.cron})")
    }

    fun addSetuStep(type: String, label: String, subtitle: String, prompt: String) {
        val node = SetuNode(
            id = "n-${System.currentTimeMillis()}",
            type = type,
            label = label,
            subtitle = subtitle,
            prompt = prompt
        )
        _setuNodes.value = _setuNodes.value + node
        appendSetuLog("info", "Added step '$label' ($type)")
    }

    fun removeSetuStep(nodeId: String) {
        if (_isSetuRunning.value) return
        _setuNodes.value = _setuNodes.value.filterNot { it.id == nodeId }
    }

    fun runSetuPipeline() {
        if (_isSetuRunning.value || _setuNodes.value.isEmpty()) return
        _isSetuRunning.value = true
        _setuNodes.value = _setuNodes.value.map { it.copy(status = "idle") }
        appendSetuLog("info", "Running workflow '${_activeTemplateName.value}'...")

        viewModelScope.launch {
            var accumulatedContext = ""
            val snapshot = _setuNodes.value
            for (node in snapshot) {
                _setuNodes.value = _setuNodes.value.map {
                    if (it.id == node.id) it.copy(status = "running") else it
                }
                appendSetuLog("info", "Executing [${node.type}] ${node.label}...")

                val output = withContext(Dispatchers.IO) {
                    when (node.type) {
                        "trigger" -> "Triggered at ${nowTime()} (${_activeCron.value})"
                        "search" -> {
                            val results = webSearchSkill.search(node.prompt.ifBlank { _activeTemplateName.value }, 3)
                            if (results.isEmpty()) "No web hits for '${node.prompt}'."
                            else results.joinToString("\n") { "- ${it.title}: ${it.snippet}" }
                        }
                        "agent" -> {
                            ollamaClient.chat(
                                model = "",
                                systemPrompt = "You are Setu, Sutra's automated workflow reasoning engine. Be crisp and structured.",
                                userMessage = if (accumulatedContext.isNotBlank()) {
                                    "Workflow context:\n$accumulatedContext\n\nTask:\n${node.prompt}"
                                } else {
                                    node.prompt
                                },
                                agentId = "setu"
                            )
                        }
                        else -> "Action '${node.label}' completed successfully."
                    }
                }
                accumulatedContext += "\n[${node.label}]\n$output\n"
                val failed = output.startsWith("Error") || output.startsWith("⚠️")
                _setuNodes.value = _setuNodes.value.map {
                    if (it.id == node.id) it.copy(status = if (failed) "error" else "done") else it
                }
                appendSetuLog(if (failed) "warn" else "success", "${node.label}: ${output.take(180)}")
                delay(150)
            }
            appendSetuLog("success", "Workflow '${_activeTemplateName.value}' finished.")
            _isSetuRunning.value = false
        }
    }

    fun generateSetuWorkflow(goal: String) {
        val clean = goal.trim()
        if (clean.isBlank() || _isSetuRunning.value) return
        appendSetuLog("info", "Synthesizing workflow for: $clean")
        _activeTemplateName.value = clean.take(36)
        _setuNodes.value = listOf(
            SetuNode("g1-${System.currentTimeMillis()}", "trigger", "Manual / Cron", "On demand or scheduled", clean),
            SetuNode("g2-${System.currentTimeMillis()}", "search", "Context Gather", "Search relevant live context", clean),
            SetuNode("g3-${System.currentTimeMillis()}", "agent", "Setu AI Execute", "Process & format outcome", "Execute workflow goal thoroughly: $clean"),
            SetuNode("g4-${System.currentTimeMillis()}", "action", "Dispatch Result", "Log & summarize output", "Deliver final report.")
        )
        runSetuPipeline()
    }

    private fun appendSetuLog(level: String, message: String) {
        _setuLogs.value = (_setuLogs.value + SetuLogEntry("log-${System.currentTimeMillis()}", nowTime(), level, message)).takeLast(40)
    }

    // ==================== VANI METHODS ====================
    fun setVaniPlatform(v: String) { _vaniPlatform.value = v }
    fun setVaniTone(v: String) { _vaniTone.value = v }
    fun setVaniLength(v: String) { _vaniLength.value = v }
    fun setVaniStyle(v: String) { _vaniStyle.value = v }
    fun setVaniActiveIndex(idx: Int) { _vaniActiveIndex.value = idx }

    fun generateVaniContent(topic: String) {
        val clean = topic.trim()
        if (clean.isBlank() || _isVaniGenerating.value) return
        _isVaniGenerating.value = true

        val platform = _vaniPlatform.value
        val tone = _vaniTone.value
        val length = _vaniLength.value
        val style = _vaniStyle.value

        viewModelScope.launch {
            val result = withContext(Dispatchers.IO) {
                ollamaClient.chat(
                    model = "",
                    systemPrompt = """
                        You are Vani, Sutra's AI Content & Script Studio.
                        Write publish-ready content directly without meta preamble.
                        Target Platform: $platform
                        Tone: $tone | Length: $length | Style: $style
                    """.trimIndent(),
                    userMessage = clean,
                    agentId = "vani"
                )
            }
            val draft = VaniDraft(
                id = "d-${System.currentTimeMillis()}",
                platform = platform,
                tone = tone,
                length = length,
                style = style,
                prompt = clean,
                content = result
            )
            val updated = _vaniDrafts.value + draft
            _vaniDrafts.value = updated
            _vaniActiveIndex.value = updated.lastIndex
            _isVaniGenerating.value = false
        }
    }

    fun shareVaniText(text: String) {
        deviceControlSkill.shareText(text)
    }

    private fun nowTime(): String =
        SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
}
