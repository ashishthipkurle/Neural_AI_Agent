package com.neuralai.agent.core.llm

import android.content.Context
import android.util.Base64
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Unified Cloud + Local LLM router for Sutra Mobile.
 * Uses Android's OkHttpClient so Cloud HTTPS (Gemini, OpenAI, Claude, Groq, OpenRouter, etc.)
 * and Local/LAN HTTP endpoints (Ollama, Sutra PC Backend) work reliably without CIO TLS bugs.
 */
@Singleton
class OllamaClient @Inject constructor(
    @ApplicationContext private val context: Context,
    private val okHttpClient: OkHttpClient
) {
    private val prefs by lazy {
        context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
    }

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()
    private val activeCalls = ConcurrentHashMap.newKeySet<Call>()

    fun cancelActiveRequests() {
        val snapshot = activeCalls.toList()
        activeCalls.clear()
        snapshot.forEach { call ->
            try {
                call.cancel()
            } catch (_: Throwable) {
            }
        }
    }

    private suspend fun executeCancellableCall(
        client: OkHttpClient,
        request: Request
    ): Pair<Int, String> = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        suspendCancellableCoroutine { cont ->
            val call = client.newCall(request)
            activeCalls.add(call)
            cont.invokeOnCancellation {
                activeCalls.remove(call)
                try {
                    call.cancel()
                } catch (_: Throwable) {
                }
            }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    activeCalls.remove(call)
                    if (cont.isActive) {
                        cont.resumeWithException(e)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    try {
                        response.use { resp ->
                            val code = resp.code
                            val body = resp.body?.string().orEmpty()
                            activeCalls.remove(call)
                            if (cont.isActive) {
                                cont.resume(code to body)
                            }
                        }
                    } catch (t: Throwable) {
                        activeCalls.remove(call)
                        if (cont.isActive) {
                            cont.resumeWithException(t)
                        }
                    }
                }
            })
        }
    }

    var baseUrl = "http://127.0.0.1:11434/api"

    fun getRoutingMode(): String = prefs.getString("llm_routing_mode", "auto") ?: "auto"
    fun getActiveProviderId(): String = prefs.getString("llm_active_provider", "ollama") ?: "ollama"
    fun getActiveModel(): String = prefs.getString("llm_active_model", "qwen2.5:1.5b") ?: "qwen2.5:1.5b"

    fun getApiKey(providerId: String): String =
        prefs.getString("llm_api_key_$providerId", "")?.trim() ?: ""

    fun getBaseUrl(providerId: String): String {
        val spec = LlmProviderCatalog.find(providerId)
        val saved = prefs.getString("llm_base_url_$providerId", null)?.trim()
        if (!saved.isNullOrBlank()) return saved
        return when (providerId) {
            "ollama" -> (prefs.getString("ollama_url", spec.defaultBaseUrl) ?: spec.defaultBaseUrl).ifBlank { baseUrl }
            "pc_backend" -> (prefs.getString("trading_api_url", spec.defaultBaseUrl) ?: spec.defaultBaseUrl)
            else -> spec.defaultBaseUrl
        }
    }

    private fun resolveTarget(): Triple<LlmProviderSpec, String, String> {
        val mode = getRoutingMode()
        val chosenId = getActiveProviderId()
        var spec = LlmProviderCatalog.find(chosenId)

        if (mode == "cloud" && spec.kind != LlmKind.CLOUD) {
            val firstWithKey = LlmProviderCatalog.cloudProviders.firstOrNull { getApiKey(it.id).isNotBlank() }
            spec = firstWithKey ?: LlmProviderCatalog.find("gemini")
        } else if (mode == "local" && spec.kind != LlmKind.LOCAL) {
            spec = LlmProviderCatalog.find("ollama")
        } else if (mode == "auto") {
            // If user already configured a Cloud key and left provider on default unconfigured local, keep user's active choice
        }

        val activeModel = getActiveModel().ifBlank { spec.defaultModels.first() }
        val chosenBase = getBaseUrl(spec.id).trimEnd('/')
        return Triple(spec, activeModel, chosenBase)
    }

    suspend fun chat(
        model: String,
        systemPrompt: String,
        userMessage: String,
        images: List<String>? = null,
        agentId: String = "indra",
        memoryContext: String? = null,
        history: List<SutraTurnMessage> = emptyList()
    ): String {
        val (spec, configuredModel, endpointBase) = resolveTarget()
        val cleanOverride = model.trim()
        val effectiveModel = if (cleanOverride.isBlank() || cleanOverride == "qwen2.5:0.5b") {
            configuredModel
        } else {
            cleanOverride
        }

        val isSmallLocalOllama = spec.id == "ollama"
        val prepared = SutraPromptHooks.preProcess(
            agentId = agentId,
            systemPromptOverride = systemPrompt,
            userMessage = userMessage,
            memoryContext = memoryContext,
            history = history,
            compactLocal = isSmallLocalOllama,
            preferredLanguageTag = getVoiceLanguageTag()
        )

        val rawResponse = when (spec.id) {
            "gemini" -> callGemini(
                apiKey = getApiKey("gemini"),
                baseUrl = endpointBase,
                model = effectiveModel,
                systemPrompt = prepared.systemPrompt,
                userMessage = prepared.userMessage,
                images = images,
                history = prepared.history
            )
            "anthropic" -> callAnthropic(
                apiKey = getApiKey("anthropic"),
                baseUrl = endpointBase,
                model = effectiveModel,
                systemPrompt = prepared.systemPrompt,
                userMessage = prepared.userMessage,
                images = images,
                history = prepared.history
            )
            "openai", "groq", "openrouter", "deepseek", "mistral" -> callOpenAiCompatible(
                providerName = spec.displayName,
                apiKey = getApiKey(spec.id),
                baseUrl = endpointBase,
                model = effectiveModel,
                systemPrompt = prepared.systemPrompt,
                userMessage = prepared.userMessage,
                images = images,
                history = prepared.history
            )
            "ollama_cloud" -> callOllamaEndpoint(
                providerName = spec.displayName,
                baseUrl = endpointBase,
                apiKey = getApiKey("ollama_cloud"),
                requiresKey = true,
                model = effectiveModel,
                systemPrompt = prepared.systemPrompt,
                userMessage = prepared.userMessage,
                images = images,
                history = prepared.history
            )
            "pc_backend" -> callPcBackend(
                baseUrl = endpointBase,
                systemPrompt = prepared.systemPrompt,
                userMessage = userMessage
            )
            else -> callOllamaEndpoint(
                providerName = "Local Ollama",
                baseUrl = endpointBase,
                apiKey = "",
                requiresKey = false,
                model = effectiveModel,
                systemPrompt = prepared.systemPrompt,
                userMessage = prepared.userMessage,
                images = images,
                history = prepared.history
            )
        }
        return SutraPromptHooks.postProcess(rawResponse, agentId = agentId, userInput = userMessage)
    }

    /**
     * Normalize past turns so multi-turn cloud requests strictly start with "user" and alternate roles cleanly.
     */
    private fun normalizeAlternatingHistory(history: List<SutraTurnMessage>): List<SutraTurnMessage> {
        val merged = mutableListOf<SutraTurnMessage>()
        for (item in history) {
            val role = if (item.role == "assistant") "assistant" else "user"
            val text = item.content.trim()
            if (text.isEmpty()) continue
            if (merged.isEmpty()) {
                if (role == "assistant") continue // Gemini/Anthropic require starting with a user turn
                merged.add(SutraTurnMessage(role, text))
            } else if (merged.last().role == role) {
                val prev = merged.removeAt(merged.lastIndex)
                merged.add(SutraTurnMessage(role, "${prev.content}\n$text"))
            } else {
                merged.add(SutraTurnMessage(role, text))
            }
        }
        // If trailing history entry is "user", keep pairs clean before appending current user message
        if (merged.isNotEmpty() && merged.last().role == "user") {
            merged.removeAt(merged.lastIndex)
        }
        return merged
    }

    private suspend fun executeGet(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutSeconds: Long = 15
    ): Pair<Int, String> {
        val client = okHttpClient.newBuilder()
            .connectTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .build()
        val reqBuilder = Request.Builder().url(url).get()
        headers.forEach { (k, v) -> reqBuilder.header(k, v) }
        return executeCancellableCall(client, reqBuilder.build())
    }

    private suspend fun executePostJson(
        url: String,
        jsonBody: String,
        headers: Map<String, String> = emptyMap(),
        readTimeoutSeconds: Long = 120
    ): Pair<Int, String> {
        val client = okHttpClient.newBuilder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(readTimeoutSeconds, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .callTimeout(0, TimeUnit.SECONDS)
            .build()
        val reqBuilder = Request.Builder()
            .url(url)
            .post(jsonBody.toRequestBody(jsonMedia))
        headers.forEach { (k, v) -> reqBuilder.header(k, v) }
        return executeCancellableCall(client, reqBuilder.build())
    }

    private fun describeException(e: Throwable): String {
        val cls = e::class.java.simpleName.ifBlank { "Exception" }
        val msg = e.localizedMessage?.trim()?.takeIf { it.isNotBlank() && it != "null" }
            ?: e.cause?.localizedMessage?.trim()?.takeIf { it.isNotBlank() && it != "null" }
        return if (msg != null) "$cls: $msg" else "$cls (check internet connection, DNS, or endpoint URL)"
    }

    suspend fun fetchLocalModels(customBaseUrl: String? = null): List<String> {
        return fetchProviderModels("ollama", "", customBaseUrl)
    }

    suspend fun fetchProviderModels(
        providerId: String,
        apiKey: String,
        customBaseUrl: String? = null
    ): List<String> {
        val spec = LlmProviderCatalog.find(providerId)
        val base = (customBaseUrl?.trim()?.ifBlank { null } ?: getBaseUrl(spec.id)).trimEnd('/')
        val cleanKey = apiKey.trim()
        return try {
            when (spec.id) {
                "gemini" -> {
                    if (cleanKey.isBlank()) return emptyList()
                    val (code, resp) = executeGet("$base/models?key=$cleanKey", timeoutSeconds = 12)
                    if (code !in 200..299) return emptyList()
                    val arr = JSONObject(resp).optJSONArray("models") ?: return emptyList()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val m = arr.optJSONObject(i) ?: continue
                            val methods = m.optJSONArray("supportedGenerationMethods")?.toString() ?: ""
                            if (!methods.contains("generateContent")) continue
                            val name = m.optString("name", "").removePrefix("models/").trim()
                            if (name.isNotBlank()) add(name)
                        }
                    }
                }
                "openai", "groq", "openrouter", "deepseek", "mistral" -> {
                    if (cleanKey.isBlank()) return emptyList()
                    val (code, resp) = executeGet(
                        "$base/models",
                        headers = mapOf("Authorization" to "Bearer $cleanKey"),
                        timeoutSeconds = 12
                    )
                    if (code !in 200..299) return emptyList()
                    val arr = JSONObject(resp).optJSONArray("data") ?: return emptyList()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val id = arr.optJSONObject(i)?.optString("id", "")?.trim() ?: ""
                            if (id.isNotBlank()) add(id)
                        }
                    }.take(30)
                }
                "ollama", "ollama_cloud" -> {
                    val headers = if (cleanKey.isNotBlank()) mapOf("Authorization" to "Bearer $cleanKey") else emptyMap()
                    val (code, resp) = executeGet("$base/tags", headers = headers, timeoutSeconds = 8)
                    if (code !in 200..299) return emptyList()
                    val arr = JSONObject(resp).optJSONArray("models") ?: return emptyList()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val name = arr.optJSONObject(i)?.optString("name", "")?.trim() ?: ""
                            if (name.isNotBlank()) add(name)
                        }
                    }
                }
                else -> emptyList()
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            emptyList()
        }
    }

    suspend fun testConnection(
        providerId: String,
        model: String,
        apiKey: String,
        customBaseUrl: String
    ): Pair<Boolean, String> {
        val spec = LlmProviderCatalog.find(providerId)
        val base = customBaseUrl.trim().ifBlank { spec.defaultBaseUrl }.trimEnd('/')
        val cleanKey = apiKey.trim()
        val activeModel = model.trim().ifBlank { spec.defaultModels.first() }
        if (spec.requiresApiKey && cleanKey.isBlank()) {
            return false to "Enter ${spec.displayName} API key first."
        }
        val reply = when (spec.id) {
            "gemini" -> callGemini(cleanKey, base, activeModel, "Reply with OK.", "Ping")
            "anthropic" -> callAnthropic(cleanKey, base, activeModel, "Reply with OK.", "Ping")
            "openai", "groq", "openrouter", "deepseek", "mistral" ->
                callOpenAiCompatible(spec.displayName, cleanKey, base, activeModel, "Reply with OK.", "Ping")
            "ollama_cloud" -> callOllamaEndpoint(spec.displayName, base, cleanKey, true, activeModel, "Reply with OK.", "Ping")
            "pc_backend" -> callPcBackend(base, "", "Ping")
            else -> {
                val models = fetchLocalModels(base)
                return if (models.isNotEmpty()) {
                    true to "Connected to Ollama (${models.size} local model(s) ready)."
                } else {
                    false to "Cannot reach Ollama at $base."
                }
            }
        }
        return if (reply.startsWith("Error") || reply.startsWith("⚠️")) {
            false to reply
        } else {
            true to "Connected to ${spec.displayName} ($activeModel)."
        }
    }

    private suspend fun callGemini(
        apiKey: String,
        baseUrl: String,
        model: String,
        systemPrompt: String,
        userMessage: String,
        images: List<String>? = null,
        history: List<SutraTurnMessage> = emptyList()
    ): String {
        val cleanKey = apiKey.trim()
        if (cleanKey.isBlank()) {
            return "⚠️ Google Gemini API key not set. Open Settings to enter your key or switch to Local Ollama."
        }
        return try {
            val cleanModel = model.trim().removePrefix("models/")
            val contentsArr = JSONArray()
            normalizeAlternatingHistory(history).forEach { turn ->
                val gemRole = if (turn.role == "assistant") "model" else "user"
                contentsArr.put(
                    JSONObject()
                        .put("role", gemRole)
                        .put("parts", JSONArray().put(JSONObject().put("text", turn.content)))
                )
            }

            val partsArr = JSONArray()
            partsArr.put(JSONObject().put("text", userMessage))
            images?.forEach { b64 ->
                if (b64.isNotBlank()) {
                    partsArr.put(
                        JSONObject().put(
                            "inline_data",
                            JSONObject()
                                .put("mime_type", "image/jpeg")
                                .put("data", b64)
                        )
                    )
                }
            }
            contentsArr.put(JSONObject().put("role", "user").put("parts", partsArr))

            val bodyJson = JSONObject()
                .put(
                    "system_instruction",
                    JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt)))
                )
                .put("contents", contentsArr)
                .put(
                    "generationConfig",
                    JSONObject().put("temperature", 0.7).put("maxOutputTokens", 4096)
                )

            val url = "${baseUrl.trimEnd('/')}/models/$cleanModel:generateContent?key=$cleanKey"
            val (code, responseText) = executePostJson(url, bodyJson.toString())

            val json = try {
                JSONObject(responseText)
            } catch (_: Exception) {
                return "⚠️ Gemini HTTP $code: ${responseText.take(220).ifBlank { "Empty response" }}"
            }
            if (json.has("error")) {
                val errMsg = json.optJSONObject("error")?.optString("message", "Unknown error") ?: responseText.take(200)
                return "⚠️ Gemini error ($code): $errMsg"
            }
            if (code !in 200..299) {
                return "⚠️ Gemini HTTP $code: ${responseText.take(220)}"
            }
            val candidates = json.optJSONArray("candidates")
            val parts = candidates?.optJSONObject(0)?.optJSONObject("content")?.optJSONArray("parts")
            val sb = StringBuilder()
            if (parts != null) {
                for (i in 0 until parts.length()) {
                    sb.append(parts.optJSONObject(i)?.optString("text", "") ?: "")
                }
            }
            sb.toString().trim().ifEmpty { "Empty response from Gemini." }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error communicating with Google Gemini: ${describeException(e)}"
        }
    }

    private suspend fun callAnthropic(
        apiKey: String,
        baseUrl: String,
        model: String,
        systemPrompt: String,
        userMessage: String,
        images: List<String>? = null,
        history: List<SutraTurnMessage> = emptyList()
    ): String {
        val cleanKey = apiKey.trim()
        if (cleanKey.isBlank()) {
            return "⚠️ Anthropic API key not set. Open Settings to configure Claude or choose another model."
        }
        return try {
            val msgsArr = JSONArray()
            normalizeAlternatingHistory(history).forEach { turn ->
                msgsArr.put(JSONObject().put("role", turn.role).put("content", turn.content))
            }
            val contentArr = JSONArray()
            images?.forEach { b64 ->
                if (b64.isNotBlank()) {
                    contentArr.put(
                        JSONObject()
                            .put("type", "image")
                            .put(
                                "source",
                                JSONObject()
                                    .put("type", "base64")
                                    .put("media_type", "image/jpeg")
                                    .put("data", b64)
                            )
                    )
                }
            }
            contentArr.put(JSONObject().put("type", "text").put("text", userMessage))
            msgsArr.put(JSONObject().put("role", "user").put("content", contentArr))

            val bodyJson = JSONObject()
                .put("model", model.trim())
                .put("max_tokens", 4096)
                .put("system", systemPrompt)
                .put("messages", msgsArr)

            val url = "${baseUrl.trimEnd('/')}/v1/messages"
            val (code, responseText) = executePostJson(
                url = url,
                jsonBody = bodyJson.toString(),
                headers = mapOf(
                    "x-api-key" to cleanKey,
                    "anthropic-version" to "2023-06-01"
                )
            )

            val json = try {
                JSONObject(responseText)
            } catch (_: Exception) {
                return "⚠️ Anthropic HTTP $code: ${responseText.take(220)}"
            }
            if (json.has("error")) {
                return "⚠️ Anthropic error ($code): ${json.optJSONObject("error")?.optString("message", responseText.take(200))}"
            }
            if (code !in 200..299) {
                return "⚠️ Anthropic HTTP $code: ${responseText.take(220)}"
            }
            val arr = json.optJSONArray("content")
            val sb = StringBuilder()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i)
                    if (item?.optString("type") == "text") {
                        sb.append(item.optString("text", ""))
                    }
                }
            }
            sb.toString().trim().ifEmpty { "Empty response from Claude." }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error communicating with Anthropic Claude: ${describeException(e)}"
        }
    }

    private suspend fun callOpenAiCompatible(
        providerName: String,
        apiKey: String,
        baseUrl: String,
        model: String,
        systemPrompt: String,
        userMessage: String,
        images: List<String>? = null,
        history: List<SutraTurnMessage> = emptyList()
    ): String {
        val cleanKey = apiKey.trim()
        if (cleanKey.isBlank()) {
            return "⚠️ $providerName API key not set. Open Settings to enter your key or switch providers."
        }
        return try {
            val msgsArr = JSONArray()
            if (systemPrompt.isNotBlank()) {
                msgsArr.put(JSONObject().put("role", "system").put("content", systemPrompt))
            }
            history.forEach { turn ->
                msgsArr.put(JSONObject().put("role", turn.role).put("content", turn.content))
            }
            if (images.isNullOrEmpty()) {
                msgsArr.put(JSONObject().put("role", "user").put("content", userMessage))
            } else {
                val userParts = JSONArray().put(JSONObject().put("type", "text").put("text", userMessage))
                images.forEach { b64 ->
                    if (b64.isNotBlank()) {
                        userParts.put(
                            JSONObject()
                                .put("type", "image_url")
                                .put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$b64"))
                        )
                    }
                }
                msgsArr.put(JSONObject().put("role", "user").put("content", userParts))
            }

            val bodyJson = JSONObject()
                .put("model", model.trim())
                .put("messages", msgsArr)
                .put("stream", false)

            val url = "${baseUrl.trimEnd('/')}/chat/completions"
            val (code, responseText) = executePostJson(
                url = url,
                jsonBody = bodyJson.toString(),
                headers = mapOf("Authorization" to "Bearer $cleanKey")
            )

            val json = try {
                JSONObject(responseText)
            } catch (_: Exception) {
                return "⚠️ $providerName HTTP $code: ${responseText.take(220)}"
            }
            if (json.has("error")) {
                val err = json.optJSONObject("error")?.optString("message") ?: json.optString("error")
                return "⚠️ $providerName error ($code): $err"
            }
            if (code !in 200..299) {
                return "⚠️ $providerName HTTP $code: ${responseText.take(220)}"
            }
            val content = json.optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content", "")
                ?.trim()
            if (content.isNullOrBlank()) "Empty response from $providerName." else content
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error communicating with $providerName: ${describeException(e)}"
        }
    }

    private suspend fun callPcBackend(
        baseUrl: String,
        systemPrompt: String,
        userMessage: String
    ): String {
        return try {
            val bodyJson = JSONObject().put("message", userMessage)
            if (systemPrompt.isNotBlank()) {
                bodyJson.put("context", systemPrompt.take(500))
            }
            val url = "${baseUrl.trimEnd('/')}/api/chat"
            val (code, responseText) = executePostJson(url, bodyJson.toString())
            if (code !in 200..299) {
                return "⚠️ Sutra PC Backend HTTP $code: ${responseText.take(220)}"
            }
            val json = JSONObject(responseText)
            json.optString("response", "").ifBlank {
                json.optString("error", "Empty response from Sutra PC Backend.")
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error communicating with Sutra PC Backend ($baseUrl): ${describeException(e)}"
        }
    }

    private suspend fun callOllamaEndpoint(
        providerName: String,
        baseUrl: String,
        apiKey: String,
        requiresKey: Boolean,
        model: String,
        systemPrompt: String,
        userMessage: String,
        images: List<String>? = null,
        history: List<SutraTurnMessage> = emptyList()
    ): String {
        val cleanKey = apiKey.trim()
        if (requiresKey && cleanKey.isBlank()) {
            return "⚠️ $providerName API key not set. Open Settings to configure it."
        }
        return try {
            val messages = mutableListOf(ChatMsg(role = "system", content = systemPrompt))
            history.forEach { turn ->
                messages.add(ChatMsg(role = turn.role, content = turn.content))
            }
            if (images.isNullOrEmpty()) {
                messages.add(ChatMsg(role = "user", content = userMessage))
            } else {
                messages.add(ChatMsg(role = "user", content = userMessage, images = images))
            }

            val localOllama = !requiresKey
            val reqOptions = if (localOllama) OllamaOptions(num_ctx = 2048, num_predict = 160) else null
            val keepAlive = if (localOllama) "30m" else null
            val chatReadTimeout = if (localOllama) 240L else 300L
            // Stream Local Ollama NDJSON chunks so each generated token resets OkHttp readTimeout
            val useStream = localOllama

            val reqObj = ChatRequest(
                model = model.trim(),
                messages = messages,
                stream = useStream,
                options = reqOptions,
                keep_alive = keepAlive
            )
            val payloadJson = kotlinx.serialization.json.Json.encodeToString(ChatRequest.serializer(), reqObj)

            val headers = buildMap {
                put("Accept", "application/json")
                if (cleanKey.isNotBlank()) put("Authorization", "Bearer $cleanKey")
            }

            val cleanBase = baseUrl.trimEnd('/')
            var usedModel = model.trim()
            var (code, responseText) = executePostJson(
                url = "$cleanBase/chat",
                jsonBody = payloadJson,
                headers = headers,
                readTimeoutSeconds = chatReadTimeout
            )

            // If Local Ollama doesn't have the default model pulled (HTTP 404 model not found),
            // auto-fallback to the first actually installed local model cleanly.
            if (!requiresKey && code == 404 && responseText.contains("not found", ignoreCase = true)) {
                val installed = fetchProviderModels("ollama", "", cleanBase)
                val fallbackModel = installed.firstOrNull { !it.equals(usedModel, ignoreCase = true) }
                if (!fallbackModel.isNullOrBlank()) {
                    usedModel = fallbackModel
                    val retryRes = executePostJson(
                        url = "$cleanBase/chat",
                        jsonBody = kotlinx.serialization.json.Json.encodeToString(
                            ChatRequest.serializer(),
                            ChatRequest(
                                model = usedModel,
                                messages = messages,
                                stream = useStream,
                                options = reqOptions,
                                keep_alive = keepAlive
                            )
                        ),
                        headers = headers,
                        readTimeoutSeconds = chatReadTimeout
                    )
                    code = retryRes.first
                    responseText = retryRes.second
                }
            }

            // If user pointed Local Ollama URL to an OpenAI-compatible llama-server (/v1), fallback to /v1/chat/completions on 404
            if (!requiresKey && code == 404) {
                val rootBase = cleanBase.removeSuffix("/api").trimEnd('/')
                val openAiUrl = if (rootBase.endsWith("/v1")) "$rootBase/chat/completions" else "$rootBase/v1/chat/completions"
                val msgsArr = JSONArray()
                messages.forEach { m ->
                    msgsArr.put(JSONObject().put("role", m.role).put("content", m.content))
                }
                val oaBody = JSONObject()
                    .put("model", usedModel)
                    .put("messages", msgsArr)
                    .put("max_tokens", 180)
                    .put("stream", false)
                val oaRes = executePostJson(
                    url = openAiUrl,
                    jsonBody = oaBody.toString(),
                    headers = headers,
                    readTimeoutSeconds = chatReadTimeout
                )
                if (oaRes.first in 200..299) {
                    val oaJson = JSONObject(oaRes.second)
                    val oaContent = oaJson.optJSONArray("choices")
                        ?.optJSONObject(0)
                        ?.optJSONObject("message")
                        ?.optString("content", "")
                        ?.trim()
                    if (!oaContent.isNullOrBlank()) return oaContent
                }
            }

            val jsonDecoder = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
            val lines = responseText.trim().split("\n")

            var fullContent = ""
            for (line in lines) {
                if (line.isNotBlank()) {
                    try {
                        val chunk = jsonDecoder.decodeFromString<ChatResponse>(line)
                        fullContent += chunk.message?.content ?: ""
                    } catch (_: Exception) {
                    }
                }
            }

            if (fullContent.isEmpty()) {
                try {
                    val json = JSONObject(responseText.trim())
                    fullContent = json.optJSONObject("message")?.optString("content", "") ?: ""
                } catch (_: Exception) {
                }
            }

            if (fullContent.isEmpty() && responseText.isNotBlank()) {
                try {
                    val json = JSONObject(responseText.trim())
                    val err = json.optString("error", "")
                    if (err.isNotEmpty()) return "⚠️ $providerName error ($code): $err"
                } catch (_: Exception) {
                }
                return "⚠️ $providerName HTTP $code: ${responseText.take(220)}"
            }

            fullContent.ifBlank { "Empty response from $providerName." }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            "Error communicating with $providerName: ${describeException(e)}"
        }
    }

    // =========================================================================
    // ZERO-BEEP CLOUD AUDIO TRANSCRIPTION (WAV -> TEXT)
    // =========================================================================

    @Volatile
    var lastSttDebugInfo: String = ""

    fun hasCloudAudioStt(): Boolean =
        getApiKey("gemini").isNotBlank() ||
            getApiKey("groq").isNotBlank() ||
            getApiKey("openai").isNotBlank()

    fun activeSttLabel(): String = when {
        getApiKey("gemini").isNotBlank() -> "Gemini STT"
        getApiKey("groq").isNotBlank() -> "Groq Whisper"
        getApiKey("openai").isNotBlank() -> "OpenAI Whisper"
        else -> "Offline Pipe"
    }

    fun getVoiceLanguageTag(): String {
        return prefs.getString("sutra_voice_language", "auto")?.trim()?.ifBlank { "auto" } ?: "auto"
    }

    suspend fun transcribeSpeechWav(
        wavBytes: ByteArray,
        isWakeCheck: Boolean = false
    ): String? {
        if (wavBytes.size <= 44) return ""
        val activeId = getActiveProviderId()

        // Prefer ultra-fast Groq Whisper if user has Groq active & keyed, else Gemini/Groq/OpenAI
        if (activeId == "groq" && getApiKey("groq").isNotBlank()) {
            callWhisperTranscription(getBaseUrl("groq"), getApiKey("groq"), "whisper-large-v3-turbo", wavBytes)
                ?.let { return it }
        }
        if (activeId == "openai" && getApiKey("openai").isNotBlank()) {
            callWhisperTranscription(getBaseUrl("openai"), getApiKey("openai"), "whisper-1", wavBytes)
                ?.let { return it }
        }

        val gemKey = getApiKey("gemini")
        if (gemKey.isNotBlank()) {
            val transcript = transcribeWavWithGemini(gemKey, wavBytes, isWakeCheck)
            if (transcript != null) return transcript
        }

        val groqKey = getApiKey("groq")
        if (groqKey.isNotBlank()) {
            callWhisperTranscription(getBaseUrl("groq"), groqKey, "whisper-large-v3-turbo", wavBytes)
                ?.let { return it }
        }

        val openAiKey = getApiKey("openai")
        if (openAiKey.isNotBlank()) {
            callWhisperTranscription(getBaseUrl("openai"), openAiKey, "whisper-1", wavBytes)
                ?.let { return it }
        }

        return null
    }

    private suspend fun transcribeWavWithGemini(
        apiKey: String,
        wavBytes: ByteArray,
        isWakeCheck: Boolean
    ): String? = withContext(Dispatchers.IO) {
        val baseUrl = getBaseUrl("gemini").trimEnd('/')
        val b64 = Base64.encodeToString(wavBytes, Base64.NO_WRAP)
        val prompt = if (isWakeCheck) {
            "Transcribe ONLY clearly spoken human words in this audio clip in lowercase. Do not guess or infer words that were not clearly spoken. If the audio contains music, chimes, clicks, tapping, breathing, static, or unclear noise rather than clear human speech, output literally: NONE"
        } else {
            "Transcribe ONLY the exact spoken words in this audio clip as plain text without explanations or quotes. The speaker may use English, Hindi, Marathi, Hinglish, Spanish, French, German, Arabic, Tamil, Telugu, Bengali, Japanese, or any other language; transcribe faithfully in the speaker's original language/script without translating. If there is no intelligible human speech, output literally: NONE"
        }

        val candidates = linkedSetOf<String>()
        val configuredModel = getActiveModel().trim().removePrefix("models/")
        if (getActiveProviderId() == "gemini" &&
            configuredModel.contains("gemini", ignoreCase = true) &&
            !configuredModel.contains("3.8")
        ) {
            candidates.add(configuredModel)
        }
        candidates.add("gemini-2.5-flash")
        candidates.add("gemini-2.5-flash-lite")
        candidates.add("gemini-2.0-flash")

        val client = okHttpClient.newBuilder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(12, TimeUnit.SECONDS)
            .writeTimeout(12, TimeUnit.SECONDS)
            .build()

        var lastErr = ""
        for (modelName in candidates) {
            // Try thinkingBudget=0 on 2.5 models first, then retry without thinkingConfig if HTTP 400
            val attempts = if (modelName.startsWith("gemini-2.5")) listOf(true, false) else listOf(false)
            for (disableThinking in attempts) {
                try {
                    val genCfg = JSONObject()
                        .put("temperature", 0.0)
                        .put("maxOutputTokens", if (disableThinking) 256 else 1024)
                    if (disableThinking) {
                        genCfg.put("thinkingConfig", JSONObject().put("thinkingBudget", 0))
                    }

                    val partsArr = JSONArray()
                        .put(JSONObject().put("text", prompt))
                        .put(
                            JSONObject().put(
                                "inline_data",
                                JSONObject()
                                    .put("mime_type", "audio/wav")
                                    .put("data", b64)
                            )
                        )

                    val bodyJson = JSONObject()
                        .put("contents", JSONArray().put(JSONObject().put("role", "user").put("parts", partsArr)))
                        .put("generationConfig", genCfg)

                    val url = "$baseUrl/models/$modelName:generateContent?key=${apiKey.trim()}"
                    val req = Request.Builder()
                        .url(url)
                        .post(bodyJson.toString().toRequestBody(jsonMedia))
                        .build()

                    var retryWithoutThinking = false
                    val (code, respText) = executeCancellableCall(client, req)
                    val result = if (code !in 200..299) {
                        lastErr = "$modelName HTTP $code"
                        android.util.Log.w("OllamaClient", "Gemini STT ($modelName, think0=$disableThinking) HTTP $code: ${respText.take(220)}")
                        if (code == 400 && disableThinking) {
                            retryWithoutThinking = true
                        }
                        null
                    } else {
                        val json = JSONObject(respText)
                        val parts = json.optJSONArray("candidates")
                            ?.optJSONObject(0)
                            ?.optJSONObject("content")
                            ?.optJSONArray("parts")
                        val sb = StringBuilder()
                        if (parts != null) {
                            for (i in 0 until parts.length()) {
                                sb.append(parts.optJSONObject(i)?.optString("text", "") ?: "")
                            }
                        }
                        val clean = sb.toString().trim()
                        val upper = clean.uppercase()
                        lastSttDebugInfo = "OK($modelName): ${clean.take(40)}"
                        if (clean.isBlank() ||
                            upper == "NONE" ||
                            upper == "NONE." ||
                            upper.startsWith("NONE ") ||
                            upper.contains("[SILENCE]") ||
                            upper.contains("NO SPEECH")
                        ) {
                            ""
                        } else {
                            clean
                        }
                    }
                    if (result != null) return@withContext result
                    if (!retryWithoutThinking) break
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    lastErr = e.localizedMessage ?: e::class.java.simpleName
                    android.util.Log.w("OllamaClient", "Gemini STT ($modelName) exception: $lastErr")
                    break
                }
            }
        }
        lastSttDebugInfo = "Err: $lastErr".take(60)
        null
    }

    private suspend fun callWhisperTranscription(
        baseUrl: String,
        apiKey: String,
        model: String,
        wavBytes: ByteArray
    ): String? = withContext(Dispatchers.IO) {
        try {
            val langSetting = getVoiceLanguageTag()
            val isoLang = langSetting.substringBefore('-').lowercase().takeIf {
                it.isNotBlank() && it != "auto" && it.length in 2..3
            }
            val bodyBuilder = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart(
                    "file",
                    "speech.wav",
                    wavBytes.toRequestBody("audio/wav".toMediaType())
                )
                .addFormDataPart("model", model)
                .addFormDataPart("response_format", "json")
            if (isoLang != null) {
                bodyBuilder.addFormDataPart("language", isoLang)
            }
            val body = bodyBuilder.build()

            val client = okHttpClient.newBuilder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(12, TimeUnit.SECONDS)
                .build()

            val req = Request.Builder()
                .url("${baseUrl.trimEnd('/')}/audio/transcriptions")
                .header("Authorization", "Bearer ${apiKey.trim()}")
                .post(body)
                .build()

            val (code, text) = executeCancellableCall(client, req)
            if (code !in 200..299) {
                android.util.Log.w("OllamaClient", "Whisper HTTP $code: ${text.take(180)}")
                return@withContext null
            }
            JSONObject(text).optString("text", "").trim()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            android.util.Log.w("OllamaClient", "Whisper STT error: ${e.message}")
            null
        }
    }
}
