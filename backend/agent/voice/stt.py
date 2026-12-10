"""
Speech-To-Text Engine

Low-latency calibrated-RMS + VAD capture with adaptive pause tolerance,
auto-continuation for multi-step commands, and optimized faster-whisper inference.
"""
import logging
import os
import time
import numpy as np

from agent.core.language_utils import (
    contains_perso_arabic_script,
    is_likely_truncated_command,
    normalize_lang_tag,
)

try:
    import webrtcvad
except ImportError:
    webrtcvad = None

try:
    import speech_recognition as sr
except ImportError:
    sr = None

try:
    from faster_whisper import WhisperModel
except ImportError:
    WhisperModel = None

logger = logging.getLogger("STT")

_URDU_CONFUSABLE_LANGS = {"ur", "ar", "fa", "ps", "sd"}
_INITIAL_PROMPTS = {
    "en": "Indra, Ashish, Brave, Chrome, Telegram, WhatsApp, YouTube, search cars, open the first link, scrape the website, make a PDF, send to Ashish on Telegram.",
    "mr": "इंद्र, क्रोम, ब्रेव, युट्युब, ओपन, सर्च, टॅब उघड, मराठी.",
    "hi": "इंद्र, क्रोम, ब्रेव, यूट्यूब, ओपन, सर्च, नया टैब खोलो, हिंदी.",
}


def _cuda_available() -> bool:
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


class SpeechToText:
    def __init__(self, model_size="base", device="auto", language: str = "auto"):
        req_dev = (device or "auto").strip().lower()
        if req_dev == "auto" or (req_dev == "cuda" and not _cuda_available()):
            self.device = "cuda" if (req_dev != "cpu" and _cuda_available()) else "cpu"
        else:
            self.device = req_dev
        self.language = (language or "auto").strip().lower()
        self.last_detected_language = "en"
        self._cpu_threads = min(8, max(2, os.cpu_count() or 4))

        if webrtcvad:
            self.vad = webrtcvad.Vad(2)  # Balanced aggressiveness + RMS gate rejects room hum
        else:
            self.vad = None
            logger.warning("webrtcvad not installed. STT will rely on RMS gating.")

        if not WhisperModel:
            logger.error("faster-whisper not installed. STT will not function.")
            self.model = None
            return

        loaded = None
        for candidate in (model_size, "base", "base.en", "tiny", "tiny.en"):
            try:
                compute = "float16" if self.device == "cuda" else "int8"
                logger.info(f"Loading faster-whisper ({candidate}) on {self.device} for STT...")
                loaded = WhisperModel(
                    candidate,
                    device=self.device,
                    compute_type=compute,
                    cpu_threads=self._cpu_threads,
                )
                break
            except Exception as e:
                if self.device != "cpu":
                    logger.warning(f"Failed to load Whisper STT on {self.device} ({e}), falling back to CPU...")
                    self.device = "cpu"
                    try:
                        loaded = WhisperModel(
                            candidate,
                            device="cpu",
                            compute_type="int8",
                            cpu_threads=self._cpu_threads,
                        )
                        break
                    except Exception as cpu_err:
                        logger.warning(f"STT model {candidate} CPU fallback failed: {cpu_err}")
                else:
                    logger.warning(f"STT model {candidate} load failed: {e}")
        self.model = loaded
        if self.model is not None:
            logger.info(f"STT model loaded on {self.device}.")

    def set_language(self, language: str):
        self.language = (language or "auto").strip().lower()

    def _capture_segment(
        self,
        audio_stream,
        timeout=22,
        silence_limit=1.05,
        should_stop_callback=None,
    ):
        """Capture one voiced utterance using calibrated ambient noise floor + VAD."""
        frame_duration_ms = 30
        sample_rate = 16000
        frame_size = int(sample_rate * (frame_duration_ms / 1000.0) * 2)

        buffer = b''
        speech_frames = []
        is_speaking = False
        silence_counter = 0
        voiced_frames = 0
        base_silence_frames = max(16, int(float(silence_limit) * 1000 / frame_duration_ms))
        long_silence_frames = max(base_silence_frames, int(1.8 * 1000 / frame_duration_ms))
        pre_roll = []
        pre_roll_max = 12  # ~360ms pre-roll
        noise_floor = 0.004
        calibrated = 0

        start_time = time.time()
        while (time.time() - start_time) < timeout:
            if should_stop_callback and should_stop_callback():
                return b""
            # Exit faster if no speech ever began after 10s
            if not is_speaking and (time.time() - start_time) >= min(timeout, 10.0):
                break
            block = audio_stream.get_audio_block(timeout=0.08)
            if block is None:
                continue

            buffer += block
            while len(buffer) >= frame_size:
                frame = buffer[:frame_size]
                buffer = buffer[frame_size:]

                samples = np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
                frame_rms = float(np.sqrt(np.mean(np.square(samples))))
                try:
                    vad_speech = self.vad.is_speech(frame, sample_rate) if self.vad else True
                except Exception:
                    vad_speech = False

                if not is_speaking and calibrated < 8 and frame_rms < 0.025:
                    noise_floor = max(0.0008, min(0.02, noise_floor * 0.72 + frame_rms * 0.28))
                    calibrated += 1
                elif not is_speaking and frame_rms < max(0.003, noise_floor * 1.35):
                    noise_floor = max(0.0008, min(0.02, noise_floor * 0.96 + frame_rms * 0.04))

                is_speech = bool(vad_speech and frame_rms >= max(0.0020, noise_floor * 1.45))
                if is_speech:
                    silence_counter = 0
                    voiced_frames += 1
                    if not is_speaking:
                        is_speaking = True
                        speech_frames.extend(pre_roll)
                    speech_frames.append(frame)
                else:
                    if is_speaking:
                        speech_frames.append(frame)
                        silence_counter += 1
                        # Short commands stop briskly; longer multi-clause speech gets extra pause headroom
                        active_threshold = long_silence_frames if voiced_frames >= 100 else base_silence_frames
                        if silence_counter > active_threshold:
                            return b''.join(speech_frames)
                    else:
                        pre_roll.append(frame)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)

        return b''.join(speech_frames) if voiced_frames >= 4 else b""

    def listen(
        self,
        audio_stream,
        timeout=22,
        silence_limit=1.05,
        should_stop_callback=None,
        on_processing_callback=None,
        on_continuation_callback=None,
    ):
        """
        Listen for a command and transcribe quickly, extending once automatically if a
        mid-sentence pause leaves the utterance truncated (e.g. ending with 'and', 'open', 'make').
        """
        if not self.model:
            return ""

        if should_stop_callback and should_stop_callback():
            return ""

        if not audio_stream.start():
            return ""
        audio_stream.clear_buffer()

        logger.info("Listening for command...")
        audio_bytes = self._capture_segment(
            audio_stream,
            timeout=timeout,
            silence_limit=silence_limit,
            should_stop_callback=should_stop_callback,
        )
        if not audio_bytes or (should_stop_callback and should_stop_callback()):
            return ""

        if callable(on_processing_callback):
            try:
                on_processing_callback()
            except Exception:
                pass

        first_text = self._transcribe(audio_bytes)
        if not first_text or (should_stop_callback and should_stop_callback()):
            return ""

        # If user paused mid-command (e.g. "open brave search cars and ..."), listen briefly for continuation
        if is_likely_truncated_command(first_text):
            if callable(on_continuation_callback):
                try:
                    on_continuation_callback(first_text)
                except Exception:
                    pass
            tail_bytes = self._capture_segment(
                audio_stream,
                timeout=6.0,
                silence_limit=1.25,
                should_stop_callback=should_stop_callback,
            )
            if tail_bytes and not (should_stop_callback and should_stop_callback()):
                if callable(on_processing_callback):
                    try:
                        on_processing_callback()
                    except Exception:
                        pass
                tail_text = self._transcribe(tail_bytes)
                if tail_text:
                    combined = f"{first_text} {tail_text}".strip()
                    logger.info(f"Stitched multi-clause command: {combined}")
                    return combined

        return first_text

    def _try_google_stt(self, audio_bytes: bytes, bcp47_lang: str) -> str:
        """Fast online Web Speech pass for Indic languages (e.g. Marathi mr-IN / Hindi hi-IN)."""
        if sr is None or not audio_bytes:
            return ""
        try:
            rec = sr.Recognizer()
            rec.operation_timeout = 2.4
            audio_data = sr.AudioData(audio_bytes, 16000, 2)
            txt = rec.recognize_google(audio_data, language=bcp47_lang)
            return str(txt or "").strip()
        except Exception:
            return ""

    def _run_whisper_pass(self, audio_np, lang_code: str = None, initial_prompt: str = None):
        """Run one faster-whisper pass and return (text, lang, info, avg_logprob)."""
        segments_iter, info = self.model.transcribe(
            audio_np,
            beam_size=1,
            vad_filter=False,
            language=lang_code,
            initial_prompt=initial_prompt,
            condition_on_previous_text=False,
            no_speech_threshold=0.58,
        )
        segments = [s for s in segments_iter if getattr(s, "no_speech_prob", 0.0) < 0.65]
        text = " ".join(s.text for s in segments).strip()
        avg_lp = (
            sum(float(getattr(s, "avg_logprob", -1.0)) for s in segments) / len(segments)
            if segments else -99.0
        )
        detected = lang_code or str(getattr(info, "language", "en") or "en").lower()
        return text, detected.lower(), info, avg_lp

    def _transcribe(self, audio_bytes):
        try:
            audio_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            if float(np.sqrt(np.mean(np.square(audio_np)))) < 0.0018:
                return ""

            lang_arg = None
            bcp47 = normalize_lang_tag(self.language)
            if self.language and self.language != "auto":
                lang_arg = self.language.split("-", 1)[0].lower()

            # Explicit Indic preference (mr-IN / hi-IN): try Google Web Speech first for
            # crisp Marathi+English code-switching, falling back to Whisper cleanly offline.
            if lang_arg in ("mr", "hi"):
                g_text = self._try_google_stt(audio_bytes, bcp47 or f"{lang_arg}-IN")
                if g_text and not contains_perso_arabic_script(g_text):
                    self.last_detected_language = lang_arg
                    logger.info(f"Heard ({lang_arg} via WebSpeech): {g_text}")
                    return g_text
                res, detected, _info, _lp = self._run_whisper_pass(
                    audio_np,
                    lang_code=lang_arg,
                    initial_prompt=_INITIAL_PROMPTS.get(lang_arg),
                )
                self.last_detected_language = detected
                if res:
                    logger.info(f"Heard ({self.last_detected_language}): {res}")
                return res

            res, detected, info, _lp = self._run_whisper_pass(
                audio_np,
                lang_code=lang_arg,
                initial_prompt=_INITIAL_PROMPTS.get(lang_arg),
            )

            # In auto mode, Whisper base frequently confuses spoken Marathi/Hindi for Urdu ('ur')
            # and emits Perso-Arabic script. Redirect away from 'ur'/'ar' toward Indic or English.
            if not lang_arg and (detected in _URDU_CONFUSABLE_LANGS or contains_perso_arabic_script(res)):
                probs = dict(getattr(info, "all_language_probs", None) or [])
                p_en = float(probs.get("en", 0.0))
                p_hi = float(probs.get("hi", 0.0))
                p_mr = float(probs.get("mr", 0.0))
                logger.info(
                    f"Auto STT detected '{detected}' (probs en={p_en:.2f}, hi={p_hi:.2f}, mr={p_mr:.2f}); disambiguating away from Perso-Arabic"
                )
                if p_en >= max(p_hi, p_mr) * 1.35 and p_en >= 0.20:
                    alt_res, alt_lang, _, _ = self._run_whisper_pass(audio_np, lang_code="en")
                    if alt_res and not contains_perso_arabic_script(alt_res):
                        res, detected = alt_res, alt_lang
                else:
                    # Prefer Marathi WebSpeech / Whisper check first when Marathi prior exists, else compare mr vs hi
                    prefer_mr = p_mr >= max(0.03, p_hi * 0.45)
                    g_alt = self._try_google_stt(audio_bytes, "mr-IN" if prefer_mr else "hi-IN")
                    if g_alt and not contains_perso_arabic_script(g_alt):
                        res = g_alt
                        detected = "mr" if prefer_mr else "hi"
                    else:
                        mr_txt, _, _, mr_lp = self._run_whisper_pass(
                            audio_np, lang_code="mr", initial_prompt=_INITIAL_PROMPTS["mr"]
                        )
                        hi_txt, _, _, hi_lp = self._run_whisper_pass(
                            audio_np, lang_code="hi", initial_prompt=_INITIAL_PROMPTS["hi"]
                        )
                        if mr_txt and (prefer_mr or mr_lp >= hi_lp - 0.08 or not hi_txt):
                            res, detected = mr_txt, "mr"
                        elif hi_txt:
                            res, detected = hi_txt, "hi"
                        else:
                            en_txt, _, _, _ = self._run_whisper_pass(audio_np, lang_code="en")
                            if en_txt and not contains_perso_arabic_script(en_txt):
                                res, detected = en_txt, "en"

            self.last_detected_language = detected or "en"
            if res:
                logger.info(f"Heard ({self.last_detected_language}): {res}")
            return res
        except Exception as e:
            logger.error(f"Transcription error: {e}")
            return ""
