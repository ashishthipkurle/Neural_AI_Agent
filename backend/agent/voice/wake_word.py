"""
Wake Word Engine

Low-latency continuous Vosk streaming wake detector (parity with Android WakeWordService)
with calibrated RMS noise-floor gating and fast Whisper-tiny fallback.
"""
import collections
import json
import logging
import os
import re
import time
import numpy as np

try:
    import webrtcvad
except ImportError:
    webrtcvad = None

try:
    import vosk
    vosk.SetLogLevel(-1)
except ImportError:
    vosk = None

try:
    from faster_whisper import WhisperModel
except ImportError:
    WhisperModel = None

logger = logging.getLogger("WakeWord")


def _cuda_available() -> bool:
    try:
        import ctranslate2
        return int(ctranslate2.get_cuda_device_count()) > 0
    except Exception:
        pass
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


def _resolve_vosk_model_dir() -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    candidates = [
        os.path.join(repo_root, "android", "app", "src", "main", "assets", "model-en-in"),
        os.path.join(repo_root, "models", "vosk-model-en-in"),
        os.path.join(repo_root, "models", "model-en-in"),
    ]
    for path in candidates:
        if os.path.exists(os.path.join(path, "am", "final.mdl")):
            return path
    return ""


class WakeWordEngine:
    # Strict word-bounded wake phrase patterns covering:
    # hey/hi/hii/hello indra (and Vosk en-IN phonetic variants like indira/intra), sutra (supra/suter), hey/hi/hii/hello bro
    _WAKE_PATTERN = re.compile(
        r'\b(?:'
        r'(?:hey|hi+|high|hello+|ok(?:ay)?|yo)\s+(?:indra|indira|hindra|intra|endra|andra|indro|indri|india|in\s+dra|sutra|shutra|supra|suter|sootra|vayu|vaayu|wayu|bayu|bro+|bruh|brother|pro|neural|nero)|'
        r'indra|indira|hindra|indro|indri|heyindra|hiindra|hiiindra|sutra|supra|suter|heysutra|vayu|vaayu|heyvayu|hivayu|'
        r'wake\s+up|start\s+listening'
        r')\b',
        re.IGNORECASE,
    )
    _TRAILING_FILLERS = {"please", "plz", "uh", "um", "err", "sir", "buddy", "bro", "hey", "ok", "okay"}
    _VOSK_WAKE_GRAMMAR = json.dumps([
        "hey indira", "hi indira", "hello indira", "ok indira", "okay indira",
        "hey intra", "hi intra", "ok intra",
        "hey supra", "hi supra", "hello supra", "ok supra",
        "hey suter", "hi suter", "ok suter",
        "hey vayu", "hi vayu", "hello vayu", "ok vayu", "okay vayu", "vayu",
        "hey neural", "hi neural", "hello neural", "ok neural", "okay neural",
        "hey bro", "hi bro", "high bro", "hello bro", "hey brother", "hi brother", "hey pro", "hi pro",
        "wake up", "start listening",
        "[unk]",
    ])

    def __init__(self, wake_words=None, device="auto", model_size="tiny", language="auto"):
        self.wake_words = [w.lower() for w in (wake_words or [
            "hey indra", "hii indra", "hi indra", "hello indra", "ok indra", "indra",
            "hey sutra", "hi sutra", "hii sutra", "sutra",
            "hey vayu", "hi vayu", "hii vayu", "hello vayu", "ok vayu", "vayu",
            "hey bro", "hii bro", "hi bro", "heyy bro", "hello bro", "hey brother",
            "hey neural", "hello neural", "bhava"
        ])]
        req_dev = (device or "auto").strip().lower()
        if req_dev == "auto" or (req_dev == "cuda" and not _cuda_available()):
            self.device = "cuda" if (req_dev != "cpu" and _cuda_available()) else "cpu"
        else:
            self.device = req_dev
        self.language = (language or "auto").strip().lower()
        self._cpu_threads = min(8, max(2, os.cpu_count() or 4))

        if webrtcvad:
            self.vad = webrtcvad.Vad(2)
        else:
            self.vad = None
            logger.warning("webrtcvad not installed. Wake Word will rely on RMS gating.")

        # Primary ultra-fast streaming wake detector: offline Vosk en-IN constrained grammar (~<300ms reaction)
        self.vosk_model = None
        if vosk is not None:
            model_dir = _resolve_vosk_model_dir()
            if model_dir:
                try:
                    self.vosk_model = vosk.Model(model_dir)
                    logger.info(f"Streaming Vosk wake engine loaded cleanly from {model_dir}")
                except Exception as exc:
                    logger.warning(f"Vosk wake model init failed ({exc}); using Whisper tiny fallback")

        # Load Whisper-tiny ONLY as fallback when Vosk streaming model is unavailable
        self.model = None
        if self.vosk_model is None:
            if not WhisperModel:
                logger.error("Neither Vosk nor faster-whisper is installed. Wake Word disabled.")
                return
            loaded = None
            for candidate in (model_size, "tiny", "tiny.en"):
                try:
                    compute = "float16" if self.device == "cuda" else "int8"
                    logger.info(f"Loading faster-whisper ({candidate}) on {self.device} for wake word...")
                    loaded = WhisperModel(
                        candidate,
                        device=self.device,
                        compute_type=compute,
                        cpu_threads=self._cpu_threads,
                    )
                    break
                except Exception as e:
                    if self.device != "cpu":
                        logger.warning(f"Failed to load Whisper on {self.device} ({e}). Falling back to CPU...")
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
                            logger.warning(f"Wake model {candidate} CPU fallback failed: {cpu_err}")
                    else:
                        logger.warning(f"Wake model {candidate} load failed: {e}")
            self.model = loaded
            if self.model is not None:
                logger.info(f"faster-whisper wake word model loaded on {self.device}.")

    def set_wake_words(self, wake_words):
        if wake_words:
            self.wake_words = [str(w).strip().lower() for w in wake_words if str(w).strip()]

    def set_language(self, language: str):
        self.language = (language or "auto").strip().lower()

    def fuzzy_match(self, text):
        t = re.sub(r'[.,!?\'"]', ' ', (text or '').lower()).strip()
        t = re.sub(r'\s+', ' ', t)
        if not t:
            return False

        for ww in self.wake_words:
            if re.search(rf'\b{re.escape(ww.lower())}\b', t):
                return True

        return bool(self._WAKE_PATTERN.search(t))

    def extract_command_after_wake(self, text: str) -> str:
        """If the user spoke a command immediately after the wake word in one breath, return it."""
        cleaned = re.sub(r'[.,!?]', ' ', (text or '').strip())
        m = self._WAKE_PATTERN.search(cleaned)
        if m:
            trailing = cleaned[m.end():].strip()
            words = [w for w in trailing.split() if w]
            if len(words) >= 2:
                return trailing
            if len(words) == 1 and words[0].lower() not in self._TRAILING_FILLERS and len(words[0]) >= 2:
                return trailing
        return ""

    def listen_for_wake_word(self, audio_stream, should_pause_callback=None):
        if (self.vosk_model is None and not self.model) or not audio_stream:
            return None

        if should_pause_callback and should_pause_callback():
            return None

        if not audio_stream.start():
            time.sleep(0.25)
            return None
        audio_stream.clear_buffer()

        if self.vosk_model is not None:
            hit = self._listen_vosk_streaming(audio_stream, should_pause_callback)
            if hit is not None or (should_pause_callback and should_pause_callback()):
                return hit

        if self.model is not None:
            return self._listen_whisper_fallback(audio_stream, should_pause_callback)
        return None

    def _listen_vosk_streaming(self, audio_stream, should_pause_callback=None):
        """Stream mic PCM directly into constrained Vosk grammar for <400ms wake response."""
        rec = None
        try:
            rec = vosk.KaldiRecognizer(self.vosk_model, 16000, self._VOSK_WAKE_GRAMMAR)
        except Exception as exc:
            logger.warning(f"Vosk recognizer creation failed: {exc}")
            return None

        noise_floor = 0.004
        calibrated = 0
        recent_peak_rms = 0.0
        pre_roll = collections.deque(maxlen=15)  # ~1.5s sliding pre-roll
        last_partial = ""
        logger.info("Listening for Wake Word (streaming Vosk)...")

        while True:
            if should_pause_callback and should_pause_callback():
                return None

            block = audio_stream.get_audio_block(timeout=0.08)
            if block is None:
                continue

            samples = np.frombuffer(block, dtype=np.int16).astype(np.float32) / 32768.0
            if samples.size == 0:
                continue
            frame_rms = float(np.sqrt(np.mean(np.square(samples))))
            if calibrated < 8:
                if frame_rms < 0.025:
                    noise_floor = max(0.0008, min(0.02, noise_floor * 0.7 + frame_rms * 0.3))
                calibrated += 1
            elif frame_rms < max(0.003, noise_floor * 1.4):
                noise_floor = max(0.0008, min(0.02, noise_floor * 0.96 + frame_rms * 0.04))

            recent_peak_rms = max(frame_rms, recent_peak_rms * 0.90)
            pre_roll.append(block)
            min_wake_rms = max(0.0020, noise_floor * 1.45)

            try:
                utterance_ended = rec.AcceptWaveform(block)
            except Exception:
                continue

            if utterance_ended:
                try:
                    final_txt = json.loads(rec.Result()).get("text", "").strip()
                except Exception:
                    final_txt = ""
                if final_txt and final_txt != "[unk]" and recent_peak_rms >= min_wake_rms:
                    if self.fuzzy_match(final_txt):
                        logger.info(f"Wake Word Detected (final): {final_txt}")
                        return final_txt
                last_partial = ""
            else:
                try:
                    partial_txt = json.loads(rec.PartialResult()).get("partial", "").strip()
                except Exception:
                    partial_txt = ""
                if partial_txt and partial_txt != last_partial:
                    last_partial = partial_txt
                    if partial_txt != "[unk]" and recent_peak_rms >= min_wake_rms and self.fuzzy_match(partial_txt):
                        # Confirm brief trailing pause (~120ms) so instant wake fires smoothly without clipping
                        time.sleep(0.12)
                        if should_pause_callback and should_pause_callback():
                            return None
                        logger.info(f"Wake Word Detected (instant partial): {partial_txt}")
                        try:
                            rec.Reset()
                        except Exception:
                            pass
                        return partial_txt

    def _listen_whisper_fallback(self, audio_stream, should_pause_callback=None):
        """Calibrated RMS + VAD fallback with strict max duration cap (no 10s noise buffering)."""
        if not self.model or not self.vad:
            return None

        frame_duration_ms = 30
        sample_rate = 16000
        frame_size = int(sample_rate * (frame_duration_ms / 1000.0) * 2)

        buffer = b''
        speech_frames = []
        is_speaking = False
        silence_counter = 0
        silence_threshold = 12  # ~360ms quiet pause triggers check
        max_speech_frames = 75  # ~2.25s max segment so noise never stalls for 10s
        pre_roll = []
        pre_roll_max = 10
        noise_floor = 0.004

        logger.info("Listening for Wake Word (Whisper fallback)...")

        while True:
            if should_pause_callback and should_pause_callback():
                return None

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
                    vad_speech = self.vad.is_speech(frame, sample_rate)
                except Exception:
                    vad_speech = False

                is_speech = bool(vad_speech and frame_rms >= max(0.0025, noise_floor * 1.5))
                if not is_speech and frame_rms < 0.02:
                    noise_floor = max(0.0008, min(0.02, noise_floor * 0.96 + frame_rms * 0.04))

                if is_speech:
                    silence_counter = 0
                    if not is_speaking:
                        is_speaking = True
                        speech_frames.extend(pre_roll)
                    speech_frames.append(frame)
                    if len(speech_frames) >= max_speech_frames:
                        audio_data = b''.join(speech_frames)
                        is_speaking = False
                        speech_frames = []
                        silence_counter = 0
                        pre_roll = []
                        text = self._transcribe(audio_data)
                        if text and self.fuzzy_match(text):
                            logger.info(f"Wake Word Detected: {text}")
                            return text
                else:
                    if is_speaking:
                        speech_frames.append(frame)
                        silence_counter += 1
                        if silence_counter > silence_threshold:
                            audio_data = b''.join(speech_frames)
                            is_speaking = False
                            speech_frames = []
                            silence_counter = 0
                            pre_roll = []
                            if len(audio_data) > sample_rate * 2 * 0.35:
                                text = self._transcribe(audio_data)
                                if text and self.fuzzy_match(text):
                                    logger.info(f"Wake Word Detected: {text}")
                                    return text
                    else:
                        pre_roll.append(frame)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)

    def _transcribe(self, audio_bytes):
        if self.model is None:
            return ""
        try:
            audio_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            if float(np.sqrt(np.mean(np.square(audio_np)))) < 0.006:
                return ""
            lang_arg = None
            if self.language and self.language != "auto":
                lang_arg = self.language.split("-", 1)[0].lower()
            segments, _info = self.model.transcribe(
                audio_np,
                beam_size=1,
                vad_filter=False,
                language=lang_arg,
                condition_on_previous_text=False,
                no_speech_threshold=0.6,
            )
            text = " ".join([segment.text for segment in segments if getattr(segment, "no_speech_prob", 0.0) < 0.65])
            return text.strip()
        except Exception as e:
            logger.debug(f"Wake word transcription fallback: {e}")
            return ""
