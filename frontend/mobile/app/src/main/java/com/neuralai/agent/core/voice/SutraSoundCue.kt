package com.neuralai.agent.core.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/**
 * Generates crisp, loud, musical PCM melodies directly via AudioTrack
 * for Mic-ON, Mic-OFF, and Active-Listening cues without external audio files.
 */
object SutraSoundCue {

    private const val TAG = "SutraSoundCue"
    private const val SAMPLE_RATE = 44100
    private val cueScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val playMutex = Mutex()

    @Volatile
    private var activeTrack: AudioTrack? = null

    fun stopActive() {
        val track = activeTrack ?: return
        activeTrack = null
        try {
            track.pause()
        } catch (_: Exception) {
        }
        try {
            track.flush()
        } catch (_: Exception) {
        }
        try {
            track.stop()
        } catch (_: Exception) {
        }
    }

    private data class Note(
        val freqHz: Double,
        val startSec: Double,
        val durationSec: Double,
        val gain: Double = 1.0
    )

    /** Play crisp ascending Sutra chime when wake word triggers. */
    suspend fun playMicOnMelody(context: Context) {
        val notes = listOf(
            Note(523.25, 0.00, 0.08, 0.85),  // C5
            Note(659.25, 0.05, 0.09, 0.90),  // E5
            Note(783.99, 0.10, 0.10, 0.95),  // G5
            Note(1046.50, 0.15, 0.13, 1.00)  // C6
        )
        playSequence(context, notes, ensureAudible = true)
    }

    /** Play descending Sutra chime asynchronously when microphone turns OFF (survives Service onDestroy). */
    fun playMicOffMelodyAsync(context: Context) {
        val appCtx = context.applicationContext
        cueScope.launch {
            val notes = listOf(
                Note(783.99, 0.00, 0.10, 0.95), // G5
                Note(659.25, 0.07, 0.10, 0.90), // E5
                Note(523.25, 0.14, 0.16, 0.85)  // C5
            )
            playSequence(appCtx, notes, ensureAudible = true)
        }
    }

    /** Ultra-short crystalline pip played right before microphone opens for a command. */
    suspend fun playCommandReadyChime(context: Context) {
        val notes = listOf(
            Note(783.99, 0.00, 0.055, 0.88), // G5
            Note(1046.50, 0.04, 0.075, 0.96) // C6
        )
        playSequence(context, notes, ensureAudible = true)
    }

    private suspend fun playSequence(
        context: Context,
        notes: List<Note>,
        ensureAudible: Boolean
    ) = withContext(Dispatchers.IO) {
        playMutex.withLock {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            var restoredPrevVol = -1
            if (ensureAudible && am != null) {
                try {
                    val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC)
                    val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                    if (cur == 0 && maxVol > 0) {
                        restoredPrevVol = 0
                        am.setStreamVolume(AudioManager.STREAM_MUSIC, (maxVol * 0.65).toInt().coerceAtLeast(1), 0)
                    }
                } catch (_: Exception) {
                }
            }

            var track: AudioTrack? = null
            try {
                val totalSec = notes.maxOfOrNull { it.startSec + it.durationSec } ?: 0.35
                val totalSamples = (totalSec * SAMPLE_RATE).toInt().coerceAtLeast(1)
                val pcm = ShortArray(totalSamples)
                val mix = DoubleArray(totalSamples)

                for (note in notes) {
                    val startIdx = (note.startSec * SAMPLE_RATE).toInt().coerceAtLeast(0)
                    val lenIdx = (note.durationSec * SAMPLE_RATE).toInt().coerceAtLeast(1)
                    val endIdx = (startIdx + lenIdx).coerceAtMost(totalSamples)
                    val attackSamples = (0.012 * SAMPLE_RATE).toInt().coerceAtLeast(1)

                    for (i in startIdx until endIdx) {
                        val localIdx = i - startIdx
                        val t = localIdx.toDouble() / SAMPLE_RATE
                        val progress = localIdx.toDouble() / lenIdx
                        val attack = (localIdx.toDouble() / attackSamples).coerceAtMost(1.0)
                        val decay = exp(-3.4 * progress)
                        val env = attack * decay

                        // Fundamental + soft 2nd & 3rd harmonics so phone speakers project loudly & warmly
                        val fundamental = sin(2.0 * PI * note.freqHz * t)
                        val harmonic2 = 0.28 * sin(2.0 * PI * (note.freqHz * 2.0) * t)
                        val harmonic3 = 0.10 * sin(2.0 * PI * (note.freqHz * 3.0) * t)
                        mix[i] += note.gain * env * (fundamental + harmonic2 + harmonic3)
                    }
                }

                // Soft-clip / normalize to crisp loud 0.90 full scale without harsh distortion
                var peak = 1.0
                for (v in mix) {
                    val av = kotlin.math.abs(v)
                    if (av > peak) peak = av
                }
                val scale = (32767.0 * 0.90) / peak
                for (i in 0 until totalSamples) {
                    pcm[i] = (mix[i] * scale).toInt().coerceIn(-32767, 32767).toShort()
                }

                val byteCount = pcm.size * 2
                track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build()
                    )
                    .setBufferSizeInBytes(byteCount)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build()

                activeTrack = track
                track.write(pcm, 0, pcm.size)
                track.play()
                val sleepMs = (totalSec * 1000).toLong() + 25L
                delay(sleepMs)
            } catch (e: Exception) {
                Log.w(TAG, "Sound cue playback skipped: ${e.message}")
            } finally {
                if (activeTrack === track) activeTrack = null
                try {
                    track?.stop()
                } catch (_: Exception) {
                }
                try {
                    track?.release()
                } catch (_: Exception) {
                }
                if (restoredPrevVol == 0 && am != null) {
                    try {
                        am.setStreamVolume(AudioManager.STREAM_MUSIC, 0, 0)
                    } catch (_: Exception) {
                    }
                }
            }
        }
    }
}
