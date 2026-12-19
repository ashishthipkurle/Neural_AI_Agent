package com.neuralai.agent.core.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Text-to-Speech engine with Desktop-parity British male voice & optional PC /api/tts streaming,
 * falling back cleanly to offline Android Google TTS male voices.
 */
@Singleton
class TTSEngine @Inject constructor(
    @ApplicationContext private val context: Context,
    private val okHttpClient: OkHttpClient
) {
    companion object {
        private const val TAG = "TTSEngine"
        private const val TTS_TIMEOUT_MS = 30000L // 30 second safety timeout
        private const val BACKEND_BACKOFF_MS = 30000L
        private const val DEFAULT_SPEECH_RATE = 1.16f
        private const val MALE_VOICE_PITCH = 0.96f
        private const val FALLBACK_PITCH = 0.94f

        private val _isSpeakingFlow = MutableStateFlow(false)
        val isSpeakingFlow: StateFlow<Boolean> = _isSpeakingFlow.asStateFlow()
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val prefs = context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
    private val pcTtsClient: OkHttpClient by lazy {
        okHttpClient.newBuilder()
            .connectTimeout(550, TimeUnit.MILLISECONDS)
            .readTimeout(4500, TimeUnit.MILLISECONDS)
            .callTimeout(5500, TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }

    private var tts: TextToSpeech? = null
    private var isInitialized = false
    private var selectedMaleVoice: Voice? = null
    private var selectedMaleVoiceName: String? = null
    private var currentLocaleTag: String = "en"

    @Volatile
    private var backendBackoffUntilMs: Long = 0L

    @Volatile
    private var activeMediaPlayer: MediaPlayer? = null

    @Volatile
    private var speechGeneration: Long = 0L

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
            // Google TTS Indian & Australian English Male (verified: end/ene = male, enc/ena = female)
            "en-in-x-end", "en-in-x-ene", "en-au-x-aub", "en-au-x-aud",
            // Named male engines (Samsung/RHVoice/Alan/Daniel/Arthur/Ryan)
            "alan", "ryan", "arthur", "daniel", "oliver", "george", "brian", "russell"
        )
        val knownFemaleIds = listOf(
            "en-gb-x-gba", "en-gb-x-gbc", "en-gb-x-gbg", "en-gb-x-fis",
            "en-us-x-sfg", "en-us-x-iob", "en-us-x-iog", "en-us-x-tpc", "en-us-x-tpf",
            "en-in-x-ena", "en-in-x-enc", "en-au-x-aua", "en-au-x-auc",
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
                score += 650 - matchedMaleIdx * 12
            } else if (feat.contains("gender=male") || feat.contains("male") || name.contains("male")) {
                score += 380
            } else {
                return -500
            }

            // Prefer offline (-local) voices without disqualifying -network British male voices
            if (!v.isNetworkConnectionRequired && !name.contains("network")) {
                score += 350
            }
            if (country == "GB") score += 160
            else if (country == "IN") score += 80
            else if (country == "US") score += 60

            if (v.quality >= Voice.QUALITY_HIGH) score += 25
            return score
        }

        return voices
            .map { it to scoreVoice(it) }
            .filter { it.second > 0 }
            .maxByOrNull { it.second }
            ?.first
    }

    private fun scoreNonFemaleVoice(v: Voice, targetCountry: String): Int {
        val name = v.name.lowercase(Locale.ROOT)
        val feat = v.features.orEmpty().joinToString(",").lowercase(Locale.ROOT)
        if (feat.contains("notinstalled")) return -2000
        val femaleIds = listOf(
            "en-gb-x-gba", "en-gb-x-gbc", "en-gb-x-gbg", "en-gb-x-fis",
            "en-us-x-sfg", "en-us-x-iob", "en-us-x-iog", "en-us-x-tpc", "en-us-x-tpf",
            "en-in-x-ena", "en-in-x-enc", "en-au-x-aua", "en-au-x-auc",
            "female", "woman", "samantha", "karen", "serena", "jenny", "amy", "emma"
        )
        if (femaleIds.any { name.contains(it) || feat.contains("female") }) return -1000
        val maleIds = listOf(
            "en-gb-x-gbd", "en-gb-x-gbb", "en-gb-x-rjs",
            "en-us-x-tpd", "en-us-x-iom", "en-us-x-iol",
            "en-in-x-end", "en-in-x-ene", "en-au-x-aub", "en-au-x-aud",
            "alan", "ryan", "arthur", "daniel", "oliver", "george", "brian", "russell"
        )
        var score = if (!v.isNetworkConnectionRequired && !name.contains("network")) 350 else 0
        if (maleIds.any { name.contains(it) } || feat.contains("male") || name.contains("male")) score += 600
        if (v.locale?.country.equals(targetCountry, ignoreCase = true)) score += 120
        if (v.locale?.country.equals("GB", ignoreCase = true)) score += 40
        score += v.quality
        return score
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
                val langVoices = engine.voices?.filter { v ->
                    v.locale?.language.equals(targetLang, ignoreCase = true) &&
                        v.features.orEmpty().none { it.equals("notInstalled", ignoreCase = true) }
                }.orEmpty()
                val scoped = langVoices
                    .filter { v -> scoreNonFemaleVoice(v, targetLocale.country) > -500 }
                    .filter { v -> targetLang != "en" || v.locale?.country.equals(targetLocale.country, ignoreCase = true) }
                val pool = if (scoped.isNotEmpty()) scoped else langVoices.filter { v -> scoreNonFemaleVoice(v, targetLocale.country) > -500 }
                pool.maxByOrNull { v -> scoreNonFemaleVoice(v, targetLocale.country) }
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

    private fun resolvePcTtsBaseUrl(): String? {
        val raw = (prefs.getString("trading_api_url", "") ?: "").trim().trimEnd('/')
        if (raw.isBlank()) return null
        return raw
    }

    /**
     * Streams Desktop Piper (en_GB-alan-medium) / Edge Neural (/api/tts) audio when the PC backend
     * is reachable so Mobile matches Desktop voice 1:1. Returns false immediately when offline/unreachable.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun synthesizeAndPlayFromPc(
        cleanText: String,
        preferredLangTag: String?,
        duringCall: Boolean,
        myGen: Long
    ): Boolean {
        val now = System.currentTimeMillis()
        if (now < backendBackoffUntilMs) return false
        val baseUrl = resolvePcTtsBaseUrl() ?: return false

        val langArg = preferredLangTag?.trim().orEmpty().ifBlank { "auto" }
        val encodedText = try {
            URLEncoder.encode(cleanText, "UTF-8")
        } catch (_: Exception) {
            return false
        }
        val encodedLang = try {
            URLEncoder.encode(langArg, "UTF-8")
        } catch (_: Exception) {
            "auto"
        }
        val url = "$baseUrl/api/tts?text=$encodedText&lang=$encodedLang"

        val tmpFile: File? = withContext(Dispatchers.IO) {
            try {
                val req = Request.Builder().url(url).get().build()
                pcTtsClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        backendBackoffUntilMs = System.currentTimeMillis() + BACKEND_BACKOFF_MS
                        return@withContext null
                    }
                    val body = resp.body ?: return@withContext null
                    val bytes = body.bytes()
                    if (bytes.size < 64) return@withContext null
                    val ctype = (resp.header("Content-Type") ?: "").lowercase(Locale.ROOT)
                    val ext = if (ctype.contains("wav")) ".wav" else ".mp3"
                    val out = File.createTempFile("sutra_tts_", ext, context.cacheDir)
                    out.writeBytes(bytes)
                    out
                }
            } catch (e: Exception) {
                Log.d(TAG, "PC /api/tts unreachable (${e.message}); using offline Android male voice")
                backendBackoffUntilMs = System.currentTimeMillis() + BACKEND_BACKOFF_MS
                null
            }
        }

        if (tmpFile == null) return false
        if (speechGeneration != myGen) {
            try { tmpFile.delete() } catch (_: Exception) {}
            return false
        }

        return try {
            withTimeoutOrNull(TTS_TIMEOUT_MS) {
                suspendCancellableCoroutine { cont ->
                    val player = MediaPlayer()
                    activeMediaPlayer = player
                    try {
                        player.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(if (duringCall) AudioAttributes.USAGE_MEDIA else AudioAttributes.USAGE_ASSISTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build()
                        )
                        player.setDataSource(tmpFile.absolutePath)
                        player.setOnCompletionListener { mp ->
                            _isSpeakingFlow.value = false
                            if (activeMediaPlayer === mp) activeMediaPlayer = null
                            try { mp.release() } catch (_: Exception) {}
                            if (cont.isActive) cont.resume(true, onCancellation = null)
                        }
                        player.setOnErrorListener { mp, _, _ ->
                            _isSpeakingFlow.value = false
                            if (activeMediaPlayer === mp) activeMediaPlayer = null
                            try { mp.release() } catch (_: Exception) {}
                            if (cont.isActive) cont.resume(false, onCancellation = null)
                            true
                        }
                        player.prepare()
                        _isSpeakingFlow.value = true
                        player.start()
                        cont.invokeOnCancellation {
                            _isSpeakingFlow.value = false
                            if (activeMediaPlayer === player) activeMediaPlayer = null
                            try {
                                if (player.isPlaying) player.stop()
                            } catch (_: Exception) {}
                            try { player.release() } catch (_: Exception) {}
                        }
                    } catch (e: Exception) {
                        _isSpeakingFlow.value = false
                        if (activeMediaPlayer === player) activeMediaPlayer = null
                        try { player.release() } catch (_: Exception) {}
                        if (cont.isActive) cont.resume(false, onCancellation = null)
                    }
                }
            } ?: false
        } finally {
            try { tmpFile.delete() } catch (_: Exception) {}
        }
    }

    /**
     * Normal speak — fire and forget. Prefers Desktop /api/tts if reachable, else offline Android male voice.
     */
    fun speak(text: String, preferredLangTag: String? = null) {
        val cleanText = prepareForSpeech(text)
        if (cleanText.isBlank()) return
        val myGen = ++speechGeneration
        serviceScope.launch {
            val playedFromPc = synthesizeAndPlayFromPc(cleanText, preferredLangTag, duringCall = false, myGen = myGen)
            if (playedFromPc || speechGeneration != myGen || !isInitialized) return@launch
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
        val cleanText = prepareForSpeech(text)
        if (cleanText.isBlank()) return true
        val myGen = ++speechGeneration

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

        if (synthesizeAndPlayFromPc(cleanText, preferredLangTag, duringCall = duringCall, myGen = myGen)) {
            return true
        }
        if (speechGeneration != myGen || !isInitialized) {
            if (!isInitialized) Log.w(TAG, "TTS not initialized, cannot speak")
            return false
        }

        configureEngineForText(cleanText, preferredLangTag)
        Log.d(TAG, "Speaking (duringCall=$duringCall, lang=$currentLocaleTag): ${cleanText.take(100)}...")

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
        speechGeneration++
        activeMediaPlayer?.let { mp ->
            try {
                if (mp.isPlaying) mp.stop()
            } catch (_: Exception) {}
            try { mp.release() } catch (_: Exception) {}
            activeMediaPlayer = null
        }
        if (tts?.isSpeaking == true) {
            tts?.stop()
        }
        _isSpeakingFlow.value = false
    }

    fun isSpeaking(): Boolean = (activeMediaPlayer?.isPlaying == true) || (tts?.isSpeaking == true)

    fun shutdown() {
        stopSpeaking()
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
