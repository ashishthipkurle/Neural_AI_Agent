package com.neuralai.agent.core.llm

enum class LlmKind { CLOUD, LOCAL }

data class LlmProviderSpec(
    val id: String,
    val displayName: String,
    val kind: LlmKind,
    val defaultBaseUrl: String,
    val defaultModels: List<String>,
    val requiresApiKey: Boolean = true,
    val keyHint: String = "Enter API key..."
)

object LlmProviderCatalog {

    val providers: List<LlmProviderSpec> = listOf(
        LlmProviderSpec(
            id = "gemini",
            displayName = "Google Gemini",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://generativelanguage.googleapis.com/v1beta",
            defaultModels = listOf(
                "gemini-2.5-flash",
                "gemini-2.0-flash",
                "gemini-2.5-pro",
                "gemini-1.5-flash"
            ),
            keyHint = "AIza... (from aistudio.google.com)"
        ),
        LlmProviderSpec(
            id = "openai",
            displayName = "OpenAI",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://api.openai.com/v1",
            defaultModels = listOf(
                "gpt-4.1",
                "gpt-4o",
                "gpt-4o-mini",
                "o4-mini"
            ),
            keyHint = "sk-..."
        ),
        LlmProviderSpec(
            id = "anthropic",
            displayName = "Anthropic Claude",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://api.anthropic.com",
            defaultModels = listOf(
                "claude-sonnet-4-5",
                "claude-3-7-sonnet-latest",
                "claude-3-5-haiku-latest"
            ),
            keyHint = "sk-ant-..."
        ),
        LlmProviderSpec(
            id = "groq",
            displayName = "Groq",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://api.groq.com/openai/v1",
            defaultModels = listOf(
                "openai/gpt-oss-120b",
                "llama-3.3-70b-versatile",
                "qwen/qwen3-32b"
            ),
            keyHint = "gsk_... (from console.groq.com)"
        ),
        LlmProviderSpec(
            id = "openrouter",
            displayName = "OpenRouter",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://openrouter.ai/api/v1",
            defaultModels = listOf(
                "anthropic/claude-sonnet-4",
                "google/gemini-2.5-pro",
                "deepseek/deepseek-chat-v3-0324:free"
            ),
            keyHint = "sk-or-..."
        ),
        LlmProviderSpec(
            id = "deepseek",
            displayName = "DeepSeek",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://api.deepseek.com/v1",
            defaultModels = listOf(
                "deepseek-chat",
                "deepseek-reasoner"
            ),
            keyHint = "sk-..."
        ),
        LlmProviderSpec(
            id = "mistral",
            displayName = "Mistral AI",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://api.mistral.ai/v1",
            defaultModels = listOf(
                "codestral-latest",
                "mistral-large-latest"
            ),
            keyHint = "Mistral API key"
        ),
        LlmProviderSpec(
            id = "ollama_cloud",
            displayName = "Ollama Cloud",
            kind = LlmKind.CLOUD,
            defaultBaseUrl = "https://ollama.com/api",
            defaultModels = listOf(
                "deepseek-v3.1:671b-cloud",
                "qwen3-coder:480b-cloud",
                "gpt-oss:120b-cloud",
                "kimi-k2:1t-cloud"
            ),
            keyHint = "Ollama Cloud API key"
        ),
        LlmProviderSpec(
            id = "ollama",
            displayName = "Local Ollama",
            kind = LlmKind.LOCAL,
            defaultBaseUrl = "http://127.0.0.1:11434/api",
            defaultModels = listOf(
                "qwen2.5:1.5b",
                "qwen2.5:0.5b",
                "llama3.2:3b",
                "qwen2.5-coder:3b",
                "deepseek-r1:1.5b"
            ),
            requiresApiKey = false,
            keyHint = "No key needed for local Ollama"
        ),
        LlmProviderSpec(
            id = "pc_backend",
            displayName = "Sutra PC Backend",
            kind = LlmKind.LOCAL,
            defaultBaseUrl = "http://10.0.2.2:8000",
            defaultModels = listOf(
                "auto-pc-router"
            ),
            requiresApiKey = false,
            keyHint = "Uses Desktop Sutra backend on your LAN"
        )
    )

    val cloudProviders: List<LlmProviderSpec> = providers.filter { it.kind == LlmKind.CLOUD }
    val localProviders: List<LlmProviderSpec> = providers.filter { it.kind == LlmKind.LOCAL }

    fun find(id: String?): LlmProviderSpec {
        return providers.find { it.id == id } ?: providers.first { it.id == "ollama" }
    }
}
