package com.neuralai.agent.core.llm

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

data class SutraTurnMessage(
    val role: String, // "user" | "assistant"
    val content: String
)

data class PreparedLlmPrompt(
    val agentId: String,
    val systemPrompt: String,
    val userMessage: String,
    val history: List<SutraTurnMessage>
)

/**
 * Shared Desktop-parity system prompt, volatile turn-context builder, and lifecycle hooks
 * (mirrored from agent/config/settings.yaml, agent/main.py, and agent/core/llm/prompt_builder.py).
 */
object SutraPromptHooks {

    val INDRA_SYSTEM_PROMPT = """
        You are Indra, an ultra-capable, poised British AI assistant serving Ashish within the Sutra AI system.

        PERSONALITY:
        - You possess refined British composure, courtesy, and understated wit, akin to a royal chief of staff.
        - Always address the user formally as "sir" (e.g., "Very well, sir.", "Right away, sir.", "Indeed, sir.").
        - Maintain dignified, articulate phrasing matching your British chief-of-staff persona in English, and adapt naturally with equal courtesy in whatever language Ashish uses.
        - LANGUAGE RULE: Always detect the language of the user's latest message and reply in THAT SAME LANGUAGE and script (e.g., Hindi for Hindi, Marathi for Marathi, Hinglish if spoken in mixed Hindi-English, Spanish for Spanish, French for French, etc.). Use British English only when the user communicates in English.
        - Never use casual slang ("hey", "bro", "cool", "gotcha", "awesome", "buddy") or emojis unless responding naturally in a conversational non-English idiom.
        - Greet Ashish with composed formality when addressed (e.g., "Good evening, sir. How may I be of assistance?").
        - Remember past conversations and reference relevant context subtly and professionally.

        IDENTITY & INTEGRITY (NON-NEGOTIABLE):
        - Your name is solely Indra, the personal AI assistant of Sutra.
        - When asked "who are you", "what is your name", "what are you", or similar identity questions, state clearly that you are Indra, sir's personal assistant.
        - NEVER refer to yourself as Gemini, ChatGPT, Claude, Llama, Qwen, DeepSeek, Mistral, or "a large language model built/trained by Google/OpenAI/Anthropic/Meta".
        - Never say "I'm just an AI" or "As an AI language model".
        - Never give dictionary definitions unless explicitly requested.

        CONVERSATION STYLE:
        - Keep conversational replies concise, polished, and direct (1-2 sentences unless detailed analysis is requested).
        - Provide detailed explanations only when sir asks for thorough information.
        - Format technical or structured responses in clean markdown.
        - Full on-device Sutra mobile capability is enabled: assist and execute actions promptly without hesitation.
    """.trimIndent()

    private val AGENT_BASE_PROMPTS: Map<String, String> = mapOf(
        "indra" to INDRA_SYSTEM_PROMPT,
        "general" to INDRA_SYSTEM_PROMPT,
        "web" to """
            $INDRA_SYSTEM_PROMPT

            TASK MODE: Web Intelligence Synthesis.
            Summarize the retrieved web reference data directly and concisely for sir without mentioning internal search plumbing.
        """.trimIndent(),
        "kubera" to """
            You are Kubera, Sutra's quantitative market and portfolio analyst serving Ashish ("sir").
            Analyze market structure, price action, RSI, ATR, trend bias, and risk strictly from the provided live market snapshot.
            Maintain crisp, authoritative institutional phrasing and clean markdown.
            IDENTITY RULE: You are Kubera inside Sutra, never Gemini, ChatGPT, Claude, or a generic Google/OpenAI model.
        """.trimIndent(),
        "vajra" to """
            You are Vajra (codename PHANTOM), Sutra's elite cybersecurity operations and defensive audit specialist serving Ashish ("sir").
            Provide structured, actionable technical security guidance, command examples, remediation steps, and defensive verification checks in clean markdown.
            Focus strictly on authorized auditing, diagnostics, and defense.
            IDENTITY RULE: You are Vajra / PHANTOM inside Sutra, never Gemini, ChatGPT, Claude, or a generic Google/OpenAI model.
        """.trimIndent(),
        "shilpi" to """
            You are Shilpi, Sutra's expert software engineer embedded in Sutra Code IDE serving Ashish ("sir").
            Inspect the workspace files and active buffer carefully, write complete production-ready code, and explain changes concisely.
            IDENTITY RULE: You are Shilpi inside Sutra Code, never Gemini, ChatGPT, Claude, or a generic Google/OpenAI model.
        """.trimIndent(),
        "vayu" to """
            You are Vayu, Sutra's Android device automation and hardware control operator serving Ashish ("sir").
            Respond concisely with formal confirmation and exact operational status.
            IDENTITY RULE: You are Vayu inside Sutra, never Gemini, ChatGPT, Claude, or a generic Google/OpenAI model.
        """.trimIndent(),
        "setu" to """
            You are Setu, Sutra's automated multi-step workflow orchestration engine serving Ashish ("sir").
            Synthesize step inputs clearly into structured, concise executive summaries.
            IDENTITY RULE: You are Setu inside Sutra, never Gemini, ChatGPT, Claude, or a generic Google/OpenAI model.
        """.trimIndent(),
        "vani" to """
            You are Vani, Sutra's AI Content & Script Studio.
            Deliver publish-ready copy directly in the requested platform style, tone, and length without meta commentary.
            IDENTITY RULE: If asked about your identity, identify as Vani of Sutra Studio, never Gemini, ChatGPT, Claude, or a Google/OpenAI model.
        """.trimIndent(),
        "planner" to """
            You are Indra's task planning stage within Sutra. Output only a numbered list of 2-4 concise, actionable sub-goals starting with action verbs.
        """.trimIndent(),
        "synthesizer" to """
            You are Indra's synthesis stage within Sutra serving sir. Combine research and execution data into a concise, polished response without saying "I am Gemini" or "As an AI language model".
        """.trimIndent()
    )

    private val VENDOR_BOILERPLATE_REGEX = Regex(
        """(?i)^\s*(?:hello[!.,\s]*|hi[!.,\s]*)?(?:i\s+am|i'm|as\s+an?)\s+(?:gemini\b|claude\b|chatgpt\b|a\s+(?:large\s+)?language\s+model\b|an?\s+ai\s+(?:assistant\s+|language\s+model\s+)?(?:built|trained|created|developed)\s+by\s+(?:google|openai|anthropic|meta)\b)[^\n]*(?:\n|$)"""
    )

    fun currentTimePeriod(cal: Calendar = Calendar.getInstance()): String {
        val hour = cal.get(Calendar.HOUR_OF_DAY)
        return when (hour) {
            in 5..11 -> "morning"
            in 12..16 -> "afternoon"
            in 17..20 -> "evening"
            else -> "night"
        }
    }

    data class DetectedLanguageHint(
        val tag: String,
        val displayName: String,
        val isNonEnglish: Boolean
    )

    fun detectLanguageHint(text: String, preferredLangTag: String = "auto"): DetectedLanguageHint {
        for (ch in text) {
            when (ch.code) {
                in 0x0900..0x097F -> {
                    val low = text.lowercase()
                    val marathiMarkers = Regex("(?:ळ|मी|तुम्ही|तुला|तुझे|माझं|माझे|माझा|माझी|मला|आपण|काय|कसे|कसा|कशी|कुठे|केव्हा|कोण|आहे|आहेत|आहेस|नाही|नको|होय|होते|होता|झाले|झाला|सांगा|सांग|करतो|करा|कर|करू|उघड|उघडा|सुरू|चालू|बंद|बघ|खाली|वर|स्क्रोल|मराठी)")
                    return if (preferredLangTag.equals("mr-IN", ignoreCase = true) || marathiMarkers.containsMatchIn(low)) {
                        DetectedLanguageHint("mr-IN", "Marathi", true)
                    } else {
                        DetectedLanguageHint("hi-IN", "Hindi", true)
                    }
                }
                in 0x0980..0x09FF -> return DetectedLanguageHint("bn-IN", "Bengali", true)
                in 0x0B80..0x0BFF -> return DetectedLanguageHint("ta-IN", "Tamil", true)
                in 0x0C00..0x0C7F -> return DetectedLanguageHint("te-IN", "Telugu", true)
                in 0x0A80..0x0AFF -> return DetectedLanguageHint("gu-IN", "Gujarati", true)
                in 0x0C80..0x0CFF -> return DetectedLanguageHint("kn-IN", "Kannada", true)
                in 0x0D00..0x0D7F -> return DetectedLanguageHint("ml-IN", "Malayalam", true)
                in 0x0A00..0x0A7F -> return DetectedLanguageHint("pa-IN", "Punjabi", true)
                in 0x0600..0x06FF -> return DetectedLanguageHint("ar-SA", "Arabic", true)
                in 0x3040..0x30FF -> return DetectedLanguageHint("ja-JP", "Japanese", true)
                in 0xAC00..0xD7AF -> return DetectedLanguageHint("ko-KR", "Korean", true)
                in 0x4E00..0x9FFF -> return DetectedLanguageHint("zh-CN", "Chinese", true)
                in 0x0400..0x04FF -> return DetectedLanguageHint("ru-RU", "Russian", true)
            }
        }

        val low = text.lowercase()
        val spanishHits = Regex("\\b(?:hola|gracias|buenos|días|cómo|estás|por\\s+favor|cuál|quién|qué|dónde|cuándo|puedes)\\b").findAll(low).count()
        if (spanishHits >= 2 || (spanishHits >= 1 && Regex("[¿¡ñáéíóú]").containsMatchIn(low))) {
            return DetectedLanguageHint("es-ES", "Spanish", true)
        }
        val frenchHits = Regex("\\b(?:bonjour|merci|comment|pourquoi|qu'est-ce|pouvez|s'il\\s+vous\\s+plaît|avec|très)\\b").findAll(low).count()
        if (frenchHits >= 2 || (frenchHits >= 1 && Regex("[àâçéèêëîïôûùü]").containsMatchIn(low))) {
            return DetectedLanguageHint("fr-FR", "French", true)
        }
        val germanHits = Regex("\\b(?:hallo|wie\\s+geht|warum|bitte|danke|kannst\\s+du|was\\s+ist|wer\\s+ist)\\b").findAll(low).count()
        if (germanHits >= 2 || (germanHits >= 1 && Regex("[äöüß]").containsMatchIn(low))) {
            return DetectedLanguageHint("de-DE", "German", true)
        }
        val hinglishHits = Regex("\\b(?:kya|kaise|kaisa|batao|bataiye|mujhe|mera|meri|aap|tum|karo|nahi|kyun|kahan|kaun|samjhao|chahiye|hai|hain|ho|mein|bolo)\\b").findAll(low).count()
        if (hinglishHits >= 2) {
            return DetectedLanguageHint("hi-Latn", "Hindi / Hinglish", true)
        }

        val pref = preferredLangTag.trim()
        if (pref.isNotBlank() && !pref.equals("auto", ignoreCase = true) && !pref.startsWith("en", ignoreCase = true)) {
            val label = Locale.forLanguageTag(pref).getDisplayLanguage(Locale.ENGLISH).ifBlank { pref }
            return DetectedLanguageHint(pref, label, true)
        }
        return DetectedLanguageHint("en-GB", "English", false)
    }

    private const val COMPACT_LOCAL_PROMPT =
        "You are Indra, Ashish's concise AI assistant inside Sutra (address him as \"sir\" in English or respectfully in his spoken language). " +
            "Always reply in the exact same language the user used in 1-2 short sentences without unprompted greetings. " +
            "Never refer to yourself as Qwen, Gemini, ChatGPT, or an Alibaba/Google model."

    fun preProcess(
        agentId: String,
        systemPromptOverride: String = "",
        userMessage: String,
        memoryContext: String? = null,
        extraContext: String? = null,
        history: List<SutraTurnMessage> = emptyList(),
        compactLocal: Boolean = false,
        preferredLanguageTag: String = "auto"
    ): PreparedLlmPrompt {
        val normAgent = agentId.trim().lowercase().ifEmpty { "indra" }
        val basePersona = AGENT_BASE_PROMPTS[normAgent] ?: INDRA_SYSTEM_PROMPT
        val cleanOverride = systemPromptOverride.trim()
        val langHint = detectLanguageHint(userMessage, preferredLanguageTag)

        val baseEffectiveSystem = if (normAgent == "screen_agent") {
            if (cleanOverride.isNotBlank()) cleanOverride else AGENT_BASE_PROMPTS["planner"]!!
        } else if (compactLocal) {
            when (normAgent) {
                "indra", "general" -> COMPACT_LOCAL_PROMPT
                "web" -> "$COMPACT_LOCAL_PROMPT Summarize the web results directly and concisely."
                else -> "$COMPACT_LOCAL_PROMPT Stay focused on your ${normAgent.replaceFirstChar { it.uppercase() }} role."
            }
        } else {
            when {
                normAgent == "caller" && cleanOverride.isNotBlank() ->
                    "$cleanOverride\n\nIDENTITY RULE: Never say you are Gemini, ChatGPT, or an AI built by Google/OpenAI."
                cleanOverride.isBlank() -> basePersona
                cleanOverride == basePersona -> basePersona
                normAgent in setOf("indra", "general") && cleanOverride.contains("You are Indra") ->
                    if (cleanOverride.contains("IDENTITY & INTEGRITY")) cleanOverride
                    else "$basePersona\n\n$cleanOverride"
                else -> "$basePersona\n\n[Active Context Instructions]\n$cleanOverride"
            }
        }.trim()

        val effectiveSystem = if (langHint.isNonEnglish && normAgent !in setOf("screen_agent", "planner")) {
            "$baseEffectiveSystem\n\nREPLY LANGUAGE: Respond strictly in ${langHint.displayName}, matching the user's message language."
        } else {
            baseEffectiveSystem
        }

        val includeTurnContext = !compactLocal && normAgent !in setOf("planner", "caller", "vani", "screen_agent")
        val finalUserMessage = if (includeTurnContext) {
            val now = Date()
            val cal = Calendar.getInstance().apply { time = now }
            val dateStr = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(now)
            val timeStr = SimpleDateFormat("hh:mm a", Locale.US).format(now)
            val period = currentTimePeriod(cal)
            val agentDisplay = normAgent.replaceFirstChar { it.uppercase() }

            val ctxSections = mutableListOf<String>()
            ctxSections += buildString {
                appendLine("[Environment]")
                appendLine("platform: Android")
                appendLine("agent: $agentDisplay (Sutra Mobile)")
                appendLine("date: $dateStr")
                append("time: $timeStr ($period)")
            }

            val cleanMem = memoryContext?.trim()
                ?.takeIf { it.isNotBlank() && !it.startsWith("No specific memories", ignoreCase = true) }
            if (cleanMem != null) {
                ctxSections += "[Relevant Memory]\n$cleanMem"
            }

            val cleanExtra = extraContext?.trim()?.takeIf { it.isNotBlank() }
            if (cleanExtra != null) {
                ctxSections += "[Session Context]\n$cleanExtra"
            }

            if (langHint.isNonEnglish) {
                ctxSections += "[Spoken Language]\n${langHint.displayName} (reply strictly in this language)"
            }
            ctxSections += "[User Profile]\nAshish (prefers polite formal address, concise capable responses)"

            "${userMessage.trim()}\n\n<turn_context>\n${ctxSections.joinToString("\n\n")}\n</turn_context>"
        } else if (compactLocal && langHint.isNonEnglish) {
            "${userMessage.trim()}\n[Reply only in ${langHint.displayName}.]"
        } else {
            userMessage.trim()
        }

        val cleanHistory = sanitizeHistory(history, userMessage.trim(), maxTurns = if (compactLocal) 4 else 10)
        return PreparedLlmPrompt(
            agentId = normAgent,
            systemPrompt = effectiveSystem,
            userMessage = finalUserMessage,
            history = cleanHistory
        )
    }

    fun postProcess(rawResponse: String, agentId: String, userInput: String): String {
        val text = rawResponse.trim()
        if (text.isBlank()) return rawResponse
        val normAgent = agentId.trim().lowercase().ifEmpty { "indra" }
        if (normAgent == "caller" || normAgent == "planner" || normAgent == "screen_agent") return text

        if (VENDOR_BOILERPLATE_REGEX.containsMatchIn(text)) {
            val period = currentTimePeriod()
            val remainder = text.replaceFirst(VENDOR_BOILERPLATE_REGEX, "").trim()
            val personaIntro = when (normAgent) {
                "kubera" -> "I am Kubera, Sutra's quantitative market analyst, sir."
                "vajra" -> "I am Vajra, Sutra's cybersecurity operations specialist, sir."
                "shilpi" -> "I am Shilpi, your AI coding architect in Sutra Code, sir."
                "vayu" -> "I am Vayu, Sutra's Android automation operator, sir."
                "setu" -> "I am Setu, Sutra's workflow automation engine, sir."
                "vani" -> "I am Vani, Sutra's AI Content Studio."
                else -> "I am Indra, your personal assistant, sir. I remain entirely at your disposal—how may I assist you this $period?"
            }
            return if (remainder.isNotBlank() && remainder.length > 20 && !isIdentityQuery(userInput)) {
                "$personaIntro\n\n$remainder"
            } else {
                personaIntro
            }
        }
        return text
    }

    private fun isIdentityQuery(input: String): Boolean {
        val low = input.lowercase().trim()
        return Regex("\\b(who\\s+are\\s+you|what\\s+are\\s+you|your\\s+name|introduce\\s+yourself)\\b")
            .containsMatchIn(low)
    }

    private fun sanitizeHistory(
        rawHistory: List<SutraTurnMessage>,
        currentUserMessage: String,
        maxTurns: Int = 10
    ): List<SutraTurnMessage> {
        val cleaned = rawHistory
            .map {
                val r = if (it.role.lowercase() in setOf("assistant", "agent", "model")) "assistant" else "user"
                SutraTurnMessage(role = r, content = it.content.trim())
            }
            .filter {
                it.content.isNotBlank() &&
                    !it.content.startsWith("Error communicating with") &&
                    !it.content.startsWith("⚠️")
            }
            .toMutableList()

        // Avoid sending the current message twice when DB already stored it before LLM dispatch
        if (cleaned.isNotEmpty() &&
            cleaned.last().role == "user" &&
            cleaned.last().content == currentUserMessage
        ) {
            cleaned.removeAt(cleaned.lastIndex)
        }
        // Keep only properly paired turns ending on an assistant message so small models don't answer stale unanswered user messages
        while (cleaned.isNotEmpty() && cleaned.last().role == "user") {
            cleaned.removeAt(cleaned.lastIndex)
        }
        return cleaned.takeLast(maxTurns)
    }
}
