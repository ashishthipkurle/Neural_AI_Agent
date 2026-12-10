package com.neuralai.agent.core.voice

import android.content.Context
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.io.FileOutputStream
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Offline streaming Indian-English (en-IN) speech & wake-word engine backed by Vosk.
 * Unpacks the bundled assets/model-en-in directory to filesDir on first use and provides
 * reusable Recognizer instances with zero Android SpeechRecognizer system beeps.
 */
@Singleton
class VoskSpeechEngine @Inject constructor(
    @ApplicationContext private val context: Context
) {
    companion object {
        private const val TAG = "VoskSpeechEngine"
        private const val ASSET_MODEL_DIR = "model-en-in"
        private const val TARGET_DIR_NAME = "vosk-model-en-in"
        private const val READY_MARKER = ".ready_en_in_0_4"
        const val SAMPLE_RATE = 16000f

        /**
         * Constrained phonetic wake-word grammar built strictly from words verified present
         * in vosk-model-small-en-in-0.4 so "Hey Indra" / "Hey Sutra" / "Hey Neural" are never
         * hijacked by unrelated 60k-word priors (like "hain run") while [unk] absorbs normal speech.
         */
        private const val WAKE_GRAMMAR_JSON = """[
            "hey indira", "hello indira", "ok indira",
            "hey intra", "ok intra",
            "hey supra", "hello supra", "ok supra",
            "hey suter", "ok suter",
            "hey neural", "hello neural", "ok neural",
            "hey bro", "hi bro", "high bro", "hello bro",
            "[unk]"
        ]"""
    }

    private val modelMutex = Mutex()

    @Volatile
    private var cachedModel: Model? = null

    suspend fun ensureModel(): Model? = withContext(Dispatchers.IO) {
        cachedModel?.let { return@withContext it }
        modelMutex.withLock {
            cachedModel?.let { return@withContext it }
            try {
                val targetDir = File(context.filesDir, TARGET_DIR_NAME)
                val readyMarker = File(targetDir, READY_MARKER)
                val finalMdl = File(targetDir, "am/final.mdl")
                if (!readyMarker.exists() || !finalMdl.exists()) {
                    Log.i(TAG, "Unpacking offline Vosk en-IN model to ${targetDir.absolutePath}...")
                    if (targetDir.exists()) {
                        targetDir.deleteRecursively()
                    }
                    targetDir.mkdirs()
                    copyAssetTree(ASSET_MODEL_DIR, targetDir)
                    readyMarker.writeText("ok")
                    Log.i(TAG, "Unpacked Vosk en-IN model successfully.")
                }
                val loaded = Model(targetDir.absolutePath)
                cachedModel = loaded
                Log.i(TAG, "Vosk Model loaded cleanly.")
                loaded
            } catch (e: Exception) {
                Log.e(TAG, "Failed initializing Vosk Model: ${e.message}", e)
                null
            }
        }
    }

    suspend fun createRecognizer(): Recognizer? = withContext(Dispatchers.IO) {
        val model = ensureModel() ?: return@withContext null
        try {
            Recognizer(model, SAMPLE_RATE)
        } catch (e: Exception) {
            Log.e(TAG, "Failed creating Vosk Recognizer: ${e.message}", e)
            null
        }
    }

    suspend fun createWakeRecognizer(): Recognizer? = withContext(Dispatchers.IO) {
        val model = ensureModel() ?: return@withContext null
        try {
            Recognizer(model, SAMPLE_RATE, WAKE_GRAMMAR_JSON)
        } catch (e: Exception) {
            Log.w(TAG, "Grammar wake Recognizer fallback to full vocab: ${e.message}")
            try {
                Recognizer(model, SAMPLE_RATE)
            } catch (e2: Exception) {
                Log.e(TAG, "Failed creating Vosk WakeRecognizer: ${e2.message}", e2)
                null
            }
        }
    }

    /** Utility for one-shot recognition over a full captured PCM-16 short array. */
    suspend fun decodePcm(pcm: ShortArray): String = withContext(Dispatchers.IO) {
        if (pcm.isEmpty()) return@withContext ""
        val rec = createRecognizer() ?: return@withContext ""
        try {
            val chunkSize = 1600
            var offset = 0
            while (offset < pcm.size) {
                val len = minOf(chunkSize, pcm.size - offset)
                val slice = pcm.copyOfRange(offset, offset + len)
                rec.acceptWaveForm(slice, slice.size)
                offset += len
            }
            extractText(rec.finalResult)
        } catch (e: Exception) {
            Log.w(TAG, "One-shot Vosk decode failed: ${e.message}")
            ""
        } finally {
            try {
                rec.close()
            } catch (_: Exception) {
            }
        }
    }

    private fun cleanVoskResultText(raw: String): String {
        if (raw.isBlank()) return ""
        return raw
            .replace("[unk]", " ")
            .replace("<unk>", " ")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    fun extractPartial(json: String?): String {
        if (json.isNullOrBlank()) return ""
        return try {
            cleanVoskResultText(JSONObject(json).optString("partial", ""))
        } catch (_: Exception) {
            ""
        }
    }

    fun extractText(json: String?): String {
        if (json.isNullOrBlank()) return ""
        return try {
            cleanVoskResultText(JSONObject(json).optString("text", ""))
        } catch (_: Exception) {
            ""
        }
    }

    private fun copyAssetTree(assetPath: String, destDir: File) {
        val assets = context.assets
        val entries = assets.list(assetPath) ?: return
        for (name in entries) {
            val childAsset = "$assetPath/$name"
            val subList = assets.list(childAsset)
            if (!subList.isNullOrEmpty()) {
                val subDir = File(destDir, name)
                subDir.mkdirs()
                copyAssetTree(childAsset, subDir)
            } else {
                val outFile = File(destDir, name)
                assets.open(childAsset).use { input ->
                    FileOutputStream(outFile).use { output ->
                        input.copyTo(output, bufferSize = 16384)
                    }
                }
            }
        }
    }
}
