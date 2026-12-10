package com.neuralai.agent.ui

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.neuralai.agent.core.llm.GeminiClient
import com.neuralai.agent.core.llm.LlmProviderCatalog
import com.neuralai.agent.core.llm.OllamaClient
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class SettingsViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val ollamaClient: OllamaClient,
    private val geminiClient: GeminiClient
) : ViewModel() {

    private val prefs = context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)

    private val _ollamaUrl = MutableStateFlow(prefs.getString("ollama_url", "http://127.0.0.1:11434/api") ?: "http://127.0.0.1:11434/api")
    val ollamaUrl = _ollamaUrl.asStateFlow()

    private val _tradingApiUrl = MutableStateFlow(prefs.getString("trading_api_url", "http://10.0.2.2:8000") ?: "http://10.0.2.2:8000")
    val tradingApiUrl = _tradingApiUrl.asStateFlow()

    private val _tradingModel = MutableStateFlow(prefs.getString("trading_model", "qwen2.5:0.5b") ?: "qwen2.5:0.5b")
    val tradingModel = _tradingModel.asStateFlow()

    private val _isDarkTheme = MutableStateFlow(prefs.getBoolean("sutra_dark_theme", false))
    val isDarkTheme = _isDarkTheme.asStateFlow()

    companion object {
        val VOICE_LANGUAGE_OPTIONS: List<Pair<String, String>> = listOf(
            "auto" to "Auto (Match Spoken)",
            "en-IN" to "English",
            "hi-IN" to "Hindi",
            "mr-IN" to "Marathi",
            "es-ES" to "Spanish",
            "fr-FR" to "French",
            "de-DE" to "German",
            "ar-SA" to "Arabic",
            "ta-IN" to "Tamil",
            "te-IN" to "Telugu",
            "bn-IN" to "Bengali",
            "ja-JP" to "Japanese"
        )
    }

    private val _selectedAgent = MutableStateFlow(prefs.getString("sutra_active_agent", "Indra") ?: "Indra")
    val selectedAgent = _selectedAgent.asStateFlow()

    private val _voiceLanguage = MutableStateFlow(prefs.getString("sutra_voice_language", "auto") ?: "auto")
    val voiceLanguage = _voiceLanguage.asStateFlow()

    // Unified Desktop-parity LLM Router & Cloud/Local provider state
    private val _routingMode = MutableStateFlow(prefs.getString("llm_routing_mode", "auto") ?: "auto")
    val routingMode = _routingMode.asStateFlow()

    private val _activeProviderId = MutableStateFlow(prefs.getString("llm_active_provider", "ollama") ?: "ollama")
    val activeProviderId = _activeProviderId.asStateFlow()

    private val _activeModel = MutableStateFlow(prefs.getString("llm_active_model", "qwen2.5:1.5b") ?: "qwen2.5:1.5b")
    val activeModel = _activeModel.asStateFlow()

    private val _discoveredLocalModels = MutableStateFlow<List<String>>(emptyList())
    val discoveredLocalModels = _discoveredLocalModels.asStateFlow()

    private val _discoveredModels = MutableStateFlow<Map<String, List<String>>>(emptyMap())
    val discoveredModels = _discoveredModels.asStateFlow()

    private val _isFetchingModels = MutableStateFlow(false)
    val isFetchingModels = _isFetchingModels.asStateFlow()

    private val _testStatus = MutableStateFlow<Pair<Boolean, String>?>(null)
    val testStatus = _testStatus.asStateFlow()

    private val _isTestingConnection = MutableStateFlow(false)
    val isTestingConnection = _isTestingConnection.asStateFlow()

    init {
        ollamaClient.baseUrl = _ollamaUrl.value
        geminiClient.apiKey = getProviderApiKey("gemini")
    }

    fun getProviderApiKey(providerId: String): String {
        return prefs.getString("llm_api_key_$providerId", "") ?: ""
    }

    fun getProviderBaseUrl(providerId: String): String {
        val spec = LlmProviderCatalog.find(providerId)
        val saved = prefs.getString("llm_base_url_$providerId", null)
        if (!saved.isNullOrBlank()) return saved
        return when (providerId) {
            "ollama" -> _ollamaUrl.value
            "pc_backend" -> _tradingApiUrl.value
            else -> spec.defaultBaseUrl
        }
    }

    fun saveLlmConfiguration(
        routingMode: String,
        providerId: String,
        model: String,
        apiKey: String,
        baseUrl: String,
        tradingModel: String,
        pcBackendUrl: String
    ) {
        val cleanProvider = LlmProviderCatalog.find(providerId).id
        val spec = LlmProviderCatalog.find(cleanProvider)
        val cleanModel = model.trim().ifBlank { spec.defaultModels.first() }
        val cleanUrl = baseUrl.trim().ifBlank { spec.defaultBaseUrl }
        val cleanKey = apiKey.trim()
        val cleanMode = routingMode.trim().lowercase().let {
            if (it in listOf("auto", "cloud", "local")) it else "auto"
        }

        _routingMode.value = cleanMode
        _activeProviderId.value = cleanProvider
        _activeModel.value = cleanModel
        _tradingModel.value = tradingModel.trim().ifBlank { "qwen2.5:0.5b" }
        _tradingApiUrl.value = pcBackendUrl.trim().ifBlank { "http://10.0.2.2:8000" }

        val editor = prefs.edit()
            .putString("llm_routing_mode", cleanMode)
            .putString("llm_active_provider", cleanProvider)
            .putString("llm_active_model", cleanModel)
            .putString("llm_api_key_$cleanProvider", cleanKey)
            .putString("llm_base_url_$cleanProvider", cleanUrl)
            .putString("trading_model", _tradingModel.value)
            .putString("trading_api_url", _tradingApiUrl.value)

        if (cleanProvider == "ollama") {
            _ollamaUrl.value = cleanUrl
            ollamaClient.baseUrl = cleanUrl
            editor.putString("ollama_url", cleanUrl)
        }
        if (cleanProvider == "gemini") {
            geminiClient.apiKey = cleanKey
        }
        editor.apply()
    }

    fun refreshLocalOllamaModels(customUrl: String? = null) {
        refreshProviderModels(providerId = "ollama", apiKey = "", customUrl = customUrl, announceResult = false)
    }

    fun refreshProviderModels(
        providerId: String,
        apiKey: String = getProviderApiKey(providerId),
        customUrl: String? = null,
        announceResult: Boolean = true
    ) {
        viewModelScope.launch {
            _isFetchingModels.value = true
            try {
                val models = ollamaClient.fetchProviderModels(
                    providerId = providerId,
                    apiKey = apiKey,
                    customBaseUrl = customUrl
                )
                if (models.isNotEmpty()) {
                    _discoveredModels.value = _discoveredModels.value + (providerId to models)
                    if (providerId == "ollama") {
                        _discoveredLocalModels.value = models
                    }
                    if (announceResult) {
                        val name = LlmProviderCatalog.find(providerId).displayName
                        _testStatus.value = true to "Loaded ${models.size} models from $name. Tap any chip above to select."
                    }
                } else {
                    if (providerId == "ollama") {
                        _discoveredLocalModels.value = emptyList()
                    }
                    if (announceResult) {
                        val name = LlmProviderCatalog.find(providerId).displayName
                        _testStatus.value = false to "Could not fetch models from $name. Check API key and endpoint URL."
                    }
                }
            } finally {
                _isFetchingModels.value = false
            }
        }
    }

    fun testProviderConnection(
        providerId: String,
        model: String,
        apiKey: String,
        baseUrl: String
    ) {
        if (_isTestingConnection.value) return
        _isTestingConnection.value = true
        _testStatus.value = null
        viewModelScope.launch {
            val res = ollamaClient.testConnection(
                providerId = providerId,
                model = model,
                apiKey = apiKey,
                customBaseUrl = baseUrl
            )
            _testStatus.value = res
            _isTestingConnection.value = false
        }
    }

    fun clearTestStatus() {
        _testStatus.value = null
    }

    fun updateOllamaUrl(url: String) {
        val trimmed = url.trim()
        _ollamaUrl.value = trimmed
        ollamaClient.baseUrl = trimmed
        prefs.edit()
            .putString("ollama_url", trimmed)
            .putString("llm_base_url_ollama", trimmed)
            .apply()
    }

    fun updateTradingApiUrl(url: String) {
        val trimmed = url.trim()
        _tradingApiUrl.value = trimmed
        prefs.edit().putString("trading_api_url", trimmed).apply()
    }

    fun updateTradingModel(model: String) {
        val trimmed = model.trim()
        _tradingModel.value = trimmed
        prefs.edit().putString("trading_model", trimmed).apply()
    }

    fun updateDarkTheme(enabled: Boolean) {
        _isDarkTheme.value = enabled
        prefs.edit().putBoolean("sutra_dark_theme", enabled).apply()
    }

    fun toggleDarkTheme() {
        updateDarkTheme(!_isDarkTheme.value)
    }

    fun updateSelectedAgent(agentName: String) {
        val clean = agentName.trim().ifEmpty { "Indra" }
        _selectedAgent.value = clean
        prefs.edit().putString("sutra_active_agent", clean).apply()
    }

    fun updateVoiceLanguage(langTag: String) {
        val clean = langTag.trim().ifBlank { "auto" }
        _voiceLanguage.value = clean
        prefs.edit().putString("sutra_voice_language", clean).apply()
    }
}
