package com.neuralai.agent.core.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Text-to-Speech engine with support for in-call audio.
 */
@Singleton
class TTSEngine @Inject constructor(
    @ApplicationContext private val context: Context
) {
    companion object {
        private const val TAG = "TTSEngine"
        private const val TTS_TIMEOUT_MS = 30000L // 30 second safety timeout
        private const val DEFAULT_SPEECH_RATE = 1.20f
        private const val MALE_VOICE_PITCH = 0.96f
        private const val FALLBACK_PITCH = 0.94f

        private val _isSpeakingFlow = MutableStateFlow(false)
        val isSpeakingFlow: StateFlow<Boolean> = _isSpeakingFlow.asStateFlow()
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private var tts: TextToSpeech? = null
    private var isInitialized = false
    private var selectedMaleVoice: Voice? = null
    private var selectedMaleVoiceName: String? = null
    private var currentLocaleTag: String = "en"

    init {
        tts = TextToSpeech(context) { status ->
            if (status == TextToSpeech.SUCCESS) {
                isInitialized = true
                val engine = tts
                if (engine != null) {
                    engine.setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    var result = engine.setLanguage(Locale.UK)
                    if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
                        result = engine.setLanguage(Locale.US)
                    }

                    val chosenVoice = selectDesktopMaleVoice(engine)
                    if (chosenVoice != null) {
                        engine.voice = chosenVoice
                        selectedMaleVoice = chosenVoice
                        selectedMaleVoiceName = chosenVoice.name
                        currentLocaleTag = chosenVoice.locale?.toLanguageTag().orEmpty().ifBlank { "en" }
                        engine.setPitch(MALE_VOICE_PITCH)
                        engine.setSpeechRate(DEFAULT_SPEECH_RATE)
                        Log.i(TAG, "Selected offline-preferred male voice: ${chosenVoice.name} locale=${chosenVoice.locale} net=${chosenVoice.isNetworkConnectionRequired}")
                    } else if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
                        Log.w(TAG, "TTS Language not supported")
                    } else {
                        engine.setPitch(FALLBACK_PITCH)
                        engine.setSpeechRate(DEFAULT_SPEECH_RATE)
                        Log.w(TAG, "No explicit male voice found; using clean rate ($DEFAULT_SPEECH_RATE) fallback")
                    }
                }
                Log.d(TAG, "TTS initialized successfully (voice=${selectedMaleVoiceName ?: tts?.voice?.name})")
            } else {
                Log.e(TAG, "TTS Initialization failed with status: $status")
            }
        }
    }

    /**
     * Picks a natural British male voice matching Desktop Sutra (Alan/Ryan) from installed Android TTS voices,
     * falling back to offline/network US or Indian English male voices before female defaults.
     */
    private fun selectDesktopMaleVoice(engine: TextToSpeech): Voice? {
        val voices = try {
            engine.voices?.filter { it.locale?.language.equals("en", ignoreCase = true) }.orEmpty()
        } catch (e: Exception) {
            Log.w(TAG, "Unable to query TTS voices: ${e.message}")
            return null
        }

        if (voices.isNotEmpty()) {
            val installedPreview = voices
                .filter { v -> v.features.orEmpty().none { it.equals("notInstalled", ignoreCase = true) } }
                .take(35)
                .joinToString(" | ") { v -> "${v.name}(${v.locale},net=${v.isNetworkConnectionRequired})" }
            Log.i(TAG, "Installed EN voices (${voices.size} total): $installedPreview")
        }

        val knownMaleIds = listOf(
            // Google TTS British Male (closest to Desktop en_GB-alan-medium / en-GB-RyanNeural)
            "en-gb-x-gbd", "en-gb-x-gbb", "en-gb-x-rjs",
            // Google TTS US Male
            "en-us-x-tpd", "en-us-x-iom", "en-us-x-iol",
            // Google TTS Indian & Australian English Male
            "en-in-x-enc", "en-in-x-ene", "en-au-x-aub", "en-au-x-aud",
            // Named male engines (Samsung/RHVoice/Alan/Daniel/Arthur/Ryan)
            "alan", "ryan", "arthur", "daniel", "oliver", "george", "brian", "russell"
        )
        val knownFemaleIds = listOf(
            "en-gb-x-gba", "en-gb-x-gbc", "en-gb-x-gbg", "en-gb-x-fis",
            "en-us-x-sfg", "en-us-x-iob", "en-us-x-tpc", "en-us-x-tpf",
            "en-in-x-ena", "en-in-x-end", "en-au-x-aua", "en-au-x-auc",
            "female", "woman", "samantha", "karen", "serena", "jenny", "amy", "emma"
        )

        fun scoreVoice(v: Voice): Int {
            val name = v.name.lowercase(Locale.ROOT)
            val feat = v.features.orEmpty().joinToString(",").lowercase(Locale.ROOT)
            val country = v.locale?.country?.uppercase(Locale.ROOT).orEmpty()

            if (feat.contains("notinstalled")) {
                return -2000
            }
            if (knownFemaleIds.any { name.contains(it) || feat.contains("female") }) {
                return -1000
            }

            var score = 0
            val matchedMaleIdx = knownMaleIds.indexOfFirst { name.contains(it) }
            if (matchedMaleIdx >= 0) {
                score += 600 - matchedMaleIdx * 12
            } else if (feat.contains("gender=male") || feat.contains("male") || name.contains("male")) {
                score += 360
            } else {
                return -500
            }

            // Strongly prefer offline (-local) voices to avoid network streaming stalls/pauses per word
            if (!v.isNetworkConnectionRequired && !name.contains("network")) {
                score += 1000
            } else {
                score -= 800
            }
            if (country == "GB") score += 120
            else if (country == "IN") score += 70
            else if (country == "US") score += 50

            if (v.quality >= Voice.QUALITY_HIGH) score += 25
            return score
        }

        return voices
            .map { it to scoreVoice(it) }
            .filter { it.second > 0 }
            .maxByOrNull { it.second }
            ?.first
    }

    private fun detectSpeechLocale(text: String, preferredLangTag: String? = null): Locale {
        for (ch in text) {
            when (ch.code) {
                in 0x0900..0x097F -> {
                    val low = text.lowercase()
                    return if (Regex("(?:आहे|तुम्ही|मला|काय|कसे|नाही|माझं|सांगा)").containsMatchIn(low)) {
                        Locale("mr", "IN")
                    } else {
                        Locale("hi", "IN")
                    }
                }
                in 0x0980..0x09FF -> return Locale("bn", "IN")
                in 0x0B80..0x0BFF -> return Locale("ta", "IN")
                in 0x0C00..0x0C7F -> return Locale("te", "IN")
                in 0x0A80..0x0AFF -> return Locale("gu", "IN")
                in 0x0C80..0x0CFF -> return Locale("kn", "IN")
                in 0x0D00..0x0D7F -> return Locale("ml", "IN")
                in 0x0A00..0x0A7F -> return Locale("pa", "IN")
                in 0x0600..0x06FF -> return Locale("ar", "SA")
                in 0x3040..0x30FF -> return Locale.JAPAN
                in 0xAC00..0xD7AF -> return Locale.KOREA
                in 0x4E00..0x9FFF -> return Locale.SIMPLIFIED_CHINESE
                in 0x0400..0x04FF -> return Locale("ru", "RU")
            }
        }
        val pref = preferredLangTag?.trim().orEmpty()
        if (pref.isNotBlank() && !pref.equals("auto", ignoreCase = true) && !pref.startsWith("en", ignoreCase = true)) {
            return Locale.forLanguageTag(pref)
        }
        val lower = text.lowercase()
        return when {
            Regex("\\b(?:hola|gracias|buenos días|puedo|código|estoy|muy bien)\\b").containsMatchIn(lower) -> Locale("es", "ES")
            Regex("\\b(?:bonjour|merci|comment|avec|très bien|voilà|je suis)\\b").containsMatchIn(lower) -> Locale("fr", "FR")
            Regex("\\b(?:hallo|danke|gerne|warum|natürlich|guten)\\b").containsMatchIn(lower) -> Locale("de", "DE")
            Regex("\\b(?:kya|kaise|haan|nahi|theek|bilkul|aapka|zaroor)\\b").containsMatchIn(lower) -> Locale("en", "IN")
            else -> selectedMaleVoice?.locale ?: Locale.UK
        }
    }

    private fun configureEngineForText(text: String, preferredLangTag: String? = null) {
        val engine = tts ?: return
        val targetLocale = detectSpeechLocale(text, preferredLangTag)
        val targetLang = targetLocale.language.lowercase(Locale.ROOT)
        val defaultEngLang = selectedMaleVoice?.locale?.language?.lowercase(Locale.ROOT) ?: "en"

        if (targetLang == defaultEngLang && selectedMaleVoice != null) {
            if (currentLocaleTag != selectedMaleVoice!!.name) {
                engine.voice = selectedMaleVoice
                currentLocaleTag = selectedMaleVoice!!.name
            }
            engine.setPitch(MALE_VOICE_PITCH)
            engine.setSpeechRate(DEFAULT_SPEECH_RATE)
            return
        }

        val targetTag = targetLocale.toLanguageTag()
        if (currentLocaleTag != targetTag) {
            val bestLocalVoice = try {
                engine.voices?.filter { v ->
                    v.locale?.language.equals(targetLang, ignoreCase = true) &&
                        v.features.orEmpty().none { it.equals("notInstalled", ignoreCase = true) }
                }?.sortedByDescending { v ->
                    (if (!v.isNetworkConnectionRequired && !v.name.contains("network", true)) 1000 else 0) +
                        (if (v.locale?.country.equals(targetLocale.country, ignoreCase = true)) 100 else 0) +
                        v.quality
                }?.firstOrNull()
            } catch (_: Exception) {
                null
            }
            if (bestLocalVoice != null) {
                engine.voice = bestLocalVoice
            } else {
                engine.setLanguage(targetLocale)
            }
            currentLocaleTag = targetTag
        }
        engine.setPitch(if (targetLang == "en") MALE_VOICE_PITCH else 1.0f)
        engine.setSpeechRate(DEFAULT_SPEECH_RATE)
    }

    /**
     * Normal speak — fire and forget. Uses default audio stream.
     */
    fun speak(text: String, preferredLangTag: String? = null) {
        if (!isInitialized) return
        val cleanText = prepareForSpeech(text)
        if (cleanText.isBlank()) return
        serviceScope.launch {
            configureEngineForText(cleanText, preferredLangTag)
            _isSpeakingFlow.value = true
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(uttId: String?) {
                    _isSpeakingFlow.value = true
                }
                override fun onDone(uttId: String?) {
                    _isSpeakingFlow.value = false
                }
                @Deprecated("Deprecated in API")
                override fun onError(uttId: String?) {
                    _isSpeakingFlow.value = false
                }
            })
            tts?.speak(cleanText, TextToSpeech.QUEUE_FLUSH, null, "response_${System.currentTimeMillis()}")
        }
    }

    /**
     * Speak and wait for TTS to complete before returning.
     */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    suspend fun speakAndWaitForCompletion(
        text: String,
        duringCall: Boolean = false,
        preferredLangTag: String? = null
    ): Boolean {
        if (!isInitialized) {
            Log.w(TAG, "TTS not initialized, cannot speak")
            return false
        }

        val cleanText = prepareForSpeech(text)
        if (cleanText.isBlank()) return true
        configureEngineForText(cleanText, preferredLangTag)

        Log.d(TAG, "Speaking (duringCall=$duringCall, lang=$currentLocaleTag): ${cleanText.take(100)}...")

        // During a call, max out STREAM_MUSIC volume so the mic picks it up
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        var previousVolume = -1
        if (duringCall) {
            try {
                previousVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                val maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, maxVolume, 0)
                Log.d(TAG, "STREAM_MUSIC volume maxed ($previousVolume -> $maxVolume)")
            } catch (e: Exception) {
                Log.w(TAG, "Failed to set volume: ${e.message}")
            }
        }

        val result = withTimeoutOrNull(TTS_TIMEOUT_MS) {
            suspendCancellableCoroutine { cont ->
                val utteranceId = "await_${System.currentTimeMillis()}"

                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(uttId: String?) {
                        Log.d(TAG, "TTS utterance started: $uttId")
                        _isSpeakingFlow.value = true
                    }

                    override fun onDone(uttId: String?) {
                        Log.d(TAG, "TTS utterance completed: $uttId")
                        _isSpeakingFlow.value = false
                        if (uttId == utteranceId && cont.isActive) {
                            cont.resume(true, onCancellation = null)
                        }
                    }

                    @Deprecated("Deprecated in API")
                    override fun onError(uttId: String?) {
                        Log.e(TAG, "TTS utterance error: $uttId")
                        _isSpeakingFlow.value = false
                        if (uttId == utteranceId && cont.isActive) {
                            cont.resume(false, onCancellation = null)
                        }
                    }
                })

                // Use STREAM_MUSIC — plays through the speaker
                // Speakerphone mic picks it up and transmits to the other party
                val params = Bundle().apply {
                    putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
                }

                tts?.speak(cleanText, TextToSpeech.QUEUE_FLUSH, params, utteranceId)

                cont.invokeOnCancellation {
                    Log.d(TAG, "TTS cancelled")
                    _isSpeakingFlow.value = false
                    tts?.stop()
                }
            }
        } ?: false

        // Restore volume after TTS completes
        if (duringCall && previousVolume >= 0) {
            try {
                // Keep volume high during the call — don't restore
                // audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, previousVolume, 0)
            } catch (_: Exception) {}
        }

        Log.d(TAG, "TTS speakAndWait result: $result")
        return result
    }

    fun stopSpeaking() {
        if (tts?.isSpeaking == true) {
            tts?.stop()
            _isSpeakingFlow.value = false
        }
    }

    fun isSpeaking(): Boolean = tts?.isSpeaking == true

    fun shutdown() {
        tts?.stop()
        tts?.shutdown()
    }

    private fun prepareForSpeech(text: String): String {
        return text
            .replace(Regex("https?://\\S+"), "")
            .replace(Regex("```[\\s\\S]*?```"), " code block ")
            .replace(Regex("`([^`]*)`"), "$1")
            .replace(Regex("\\*\\*(.*?)\\*\\*"), "$1")
            .replace(Regex("\\*(.*?)\\*"), "$1")
            .replace(Regex("__(.*?)__"), "$1")
            .replace(Regex("#{1,6}\\s*"), "")
            .replace(Regex("[\uD83C-\uDBFF\uDC00-\uDFFF]+"), " ")
            .replace(Regex("[\u2600-\u27BF\uFE0F]"), " ")
            .replace(Regex("->|=>|•|\\|"), ", ")
            .replace(Regex("\\.{2,}"), ". ")
            .replace(Regex("\\s*\\n+\\s*[-*]?\\s*"), ", ")
            .replace(Regex(",\\s*,"), ",")
            .replace(Regex("\\s+"), " ")
            .trim()
    }
}
