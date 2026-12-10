package com.neuralai.agent.core.llm

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Client for Google Gemini API.
 * Uses Android's native OkHttp stack for reliable TLS/HTTP2 on-device.
 */
@Singleton
class GeminiClient @Inject constructor(
    private val okHttpClient: OkHttpClient
) {
    var apiKey: String = ""
    private val activeCalls = ConcurrentHashMap.newKeySet<Call>()

    fun cancelActiveRequests() {
        val snapshot = activeCalls.toList()
        activeCalls.clear()
        snapshot.forEach { call ->
            try { call.cancel() } catch (_: Throwable) {}
        }
    }

    suspend fun chat(
        systemPrompt: String,
        userMessage: String,
        model: String = "gemini-2.5-flash"
    ): String {
        if (apiKey.isBlank()) {
            return "⚠️ Gemini API key not set. Open Settings to configure Google Gemini or another LLM provider."
        }

        val prepared = SutraPromptHooks.preProcess(
            agentId = "indra",
            systemPromptOverride = systemPrompt,
            userMessage = userMessage
        )

        return withContext(Dispatchers.IO) {
            try {
                val url = "https://generativelanguage.googleapis.com/v1beta/models/${model.trim()}:generateContent?key=${apiKey.trim()}"
                val requestBody = buildGeminiRequestJson(prepared.systemPrompt, prepared.userMessage)
                    .toRequestBody("application/json; charset=utf-8".toMediaType())

                val req = Request.Builder().url(url).post(requestBody).build()
                val raw = suspendCancellableCoroutine { cont ->
                    val call = okHttpClient.newCall(req)
                    activeCalls.add(call)
                    cont.invokeOnCancellation {
                        activeCalls.remove(call)
                        try { call.cancel() } catch (_: Throwable) {}
                    }
                    call.enqueue(object : Callback {
                        override fun onFailure(call: Call, e: IOException) {
                            activeCalls.remove(call)
                            if (cont.isActive) cont.resumeWithException(e)
                        }

                        override fun onResponse(call: Call, response: Response) {
                            try {
                                response.use { resp ->
                                    val parsed = parseGeminiResponse(resp.body?.string().orEmpty(), resp.code)
                                    activeCalls.remove(call)
                                    if (cont.isActive) cont.resume(parsed)
                                }
                            } catch (t: Throwable) {
                                activeCalls.remove(call)
                                if (cont.isActive) cont.resumeWithException(t)
                            }
                        }
                    })
                }
                SutraPromptHooks.postProcess(raw, agentId = "indra", userInput = userMessage)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                val msg = e.localizedMessage?.takeIf { it.isNotBlank() } ?: e::class.java.simpleName
                "Error communicating with Gemini: $msg"
            }
        }
    }

    private fun buildGeminiRequestJson(systemPrompt: String, userMessage: String): String {
        // Escape special characters for JSON
        fun escapeJson(s: String): String = s
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
            .replace("\t", "\\t")

        return """
        {
            "system_instruction": {
                "parts": [{"text": "${escapeJson(systemPrompt)}"}]
            },
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": "${escapeJson(userMessage)}"}]
                }
            ],
            "generationConfig": {
                "temperature": 0.7,
                "maxOutputTokens": 8192
            }
        }
        """.trimIndent()
    }

    private fun parseGeminiResponse(responseText: String, statusCode: Int = 200): String {
        return try {
            val json = org.json.JSONObject(responseText)

            if (json.has("error")) {
                val error = json.getJSONObject("error")
                return "⚠️ Gemini API error ($statusCode): ${error.optString("message", "Unknown error")}"
            }
            if (statusCode !in 200..299) {
                return "⚠️ Gemini HTTP $statusCode: ${responseText.take(220)}"
            }

            val candidates = json.optJSONArray("candidates")
            if (candidates == null || candidates.length() == 0) {
                return "No response generated. The model may have filtered the content."
            }

            val firstCandidate = candidates.getJSONObject(0)
            val content = firstCandidate.optJSONObject("content")
            val parts = content?.optJSONArray("parts")
            
            if (parts == null || parts.length() == 0) {
                return "Empty response from Gemini."
            }

            val sb = StringBuilder()
            for (i in 0 until parts.length()) {
                val part = parts.getJSONObject(i)
                if (part.has("text")) {
                    sb.append(part.getString("text"))
                }
            }

            val result = sb.toString().trim()
            if (result.isEmpty()) "Empty response from Gemini." else result
        } catch (e: Exception) {
            android.util.Log.e("GeminiClient", "Parse error", e)
            "Failed to parse Gemini response: ${e.message}"
        }
    }
}
