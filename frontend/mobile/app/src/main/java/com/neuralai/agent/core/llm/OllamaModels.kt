package com.neuralai.agent.core.llm

import kotlinx.serialization.Serializable

@Serializable
data class ChatMsg(
    val role: String,
    val content: String,
    val images: List<String>? = null
)

@Serializable
data class OllamaOptions(
    val num_ctx: Int = 1536,
    val num_predict: Int = 180,
    val temperature: Double? = null
)

@Serializable
data class ChatRequest(
    val model: String,
    val messages: List<ChatMsg>,
    val stream: Boolean = false,
    val options: OllamaOptions? = null,
    val keep_alive: String? = null
)

@Serializable
data class ChatResponse(
    val model: String = "",
    val created_at: String = "",
    val message: ChatMsg? = null,
    val done: Boolean = false,
    val total_duration: Long? = null,
    val load_duration: Long? = null,
    val prompt_eval_count: Int? = null,
    val prompt_eval_duration: Long? = null,
    val eval_count: Int? = null,
    val eval_duration: Long? = null
)
