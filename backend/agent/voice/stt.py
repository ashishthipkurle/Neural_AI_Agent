"""
Speech-To-Text Engine

Low-latency calibrated-RMS + VAD capture with adaptive pause tolerance,
auto-continuation for multi-step commands, and multi-tier faster-whisper inference
(supporting tiny, base, small, medium, turbo / large-v3-turbo, large-v3, plus
speech-to-English translation and audio file transcription).
"""
import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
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

WHISPER_STT_MODELS: List[Dict[str, str]] = [
    {"id": "tiny", "label": "Tiny (39M · Fastest)", "params": "39M"},
    {"id": "base", "label": "Base (74M · Balanced)", "params": "74M"},
    {"id": "small", "label": "Small (244M · Accurate CPU)", "params": "244M"},
    {"id": "medium", "label": "Medium (769M · High Accuracy)", "params": "769M"},
    {"id": "turbo", "label": "Turbo (798M · Large-v3-Turbo)", "params": "798M"},
    {"id": "large-v3", "label": "Large-v3 (1.55B · Max Accuracy)", "params": "1.55B"},
]
_WHISPER_MODEL_ALIASES: Dict[str, str] = {
    "large-v3-turbo": "turbo",
    "whisper-turbo": "turbo",
    "large": "large-v3",
}
_URDU_CONFUSABLE_LANGS = {"ur", "ar", "fa", "ps", "sd"}
_INITIAL_PROMPTS = {
    "en": "Indra, Sutra, Kubera, Shilpi, Vayu, Ashish, AT GAMER 0.0, Brave, Chrome, Telegram, WhatsApp, YouTube, search cars, open the first link, select the fifth account, click the profile image.",
    "mr": "इंद्र, क्रोम, ब्रेव, युट्युब, ओपन, सर्च, टॅब उघड, मराठी.",
    "hi": "इंद्र, क्रोम, ब्रेव, यूट्यूब, ओपन, सर्च, नया टैब खोलो, हिंदी.",
}


def normalize_whisper_model_name(model_size: Optional[str]) -> str:
    clean = str(model_size or "base").strip().lower() or "base"
    return _WHISPER_MODEL_ALIASES.get(clean, clean)


def normalize_whisper_task(task: Optional[str]) -> str:
    clean = str(task or "transcribe").strip().lower()
    return "translate" if clean == "translate" else "transcribe"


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


def _default_beam_size(model_name: str, for_file: bool = False) -> int:
    if for_file:
        return 3
    if model_name.startswith(("small", "medium", "large", "turbo", "distil")):
        return 2
    return 1


class EarlyPauseTranscriber:
    """
    Speculatively transcribes captured speech during a short pause window (`pause_ms=250`)
    while VAD hangover completes (from Freefall `audio/early.py`).
    If silence holds through hangover, the already-finished transcript is used immediately.
    If speech resumes before hangover ends, the speculative result is cleanly discarded.
    """

    def __init__(
        self,
        transcribe_fn,
        *,
        pause_ms: float = 250.0,
        min_voiced_frames: int = 7,
    ) -> None:
        self._transcribe_fn = transcribe_fn
        self.pause_ms = max(100.0, float(pause_ms))
        self.min_voiced_frames = max(1, int(min_voiced_frames))
        self._lock = threading.Lock()
        self._generation = 0
        self._triggered_at_voiced = -1
        self._worker: Optional[threading.Thread] = None
        self._result_text: Optional[str] = None
        self._done = False
        self._discarded = False
        self.hits = 0
        self.discards = 0

    def maybe_start(self, *, pcm_bytes: bytes, voiced_frames: int, silence_ms: float) -> bool:
        """Kick off background transcription if speech paused >= pause_ms and not yet running."""
        if voiced_frames < self.min_voiced_frames or silence_ms < self.pause_ms or not pcm_bytes:
            return False
        with self._lock:
            if self._triggered_at_voiced == voiced_frames:
                return False
            self._triggered_at_voiced = voiced_frames
            self._generation += 1
            gen = self._generation
            self._result_text = None
            self._done = False
            self._discarded = False

        def _worker_run() -> None:
            text = ""
            try:
                text = str(self._transcribe_fn(pcm_bytes) or "").strip()
            except Exception as exc:
                logger.debug(f"Early pause transcription error: {exc}")
                text = ""
            with self._lock:
                if gen == self._generation and not self._discarded:
                    self._result_text = text
                    self._done = True

        t = threading.Thread(target=_worker_run, daemon=True, name=f"early-stt-{gen}")
        with self._lock:
            self._worker = t
        t.start()
        return True

    def invalidate_on_resumed_speech(self) -> bool:
        """Discard any in-flight or completed early snapshot when user resumes speaking."""
        with self._lock:
            was_active = self._triggered_at_voiced >= 0 and not self._discarded
            if was_active:
                self._discarded = True
                self._generation += 1
                self._result_text = None
                self._done = False
                self._triggered_at_voiced = -1
                self.discards += 1
            return was_active

    def collect(self, timeout_sec: float = 1.6) -> Optional[str]:
        """Wait briefly for a non-discarded early transcript, or return None to transcribe fresh."""
        with self._lock:
            if self._discarded or self._triggered_at_voiced < 0:
                return None
            if self._done:
                res = self._result_text
                if res:
                    self.hits += 1
                return res or None
            worker = self._worker
            gen = self._generation

        if worker is not None and worker.is_alive():
            worker.join(timeout=max(0.05, float(timeout_sec)))

        with self._lock:
            if self._discarded or gen != self._generation or not self._done:
                return None
            res = self._result_text
            if res:
                self.hits += 1
            return res or None


class SpeechToText:
    def __init__(
        self,
        model_size: str = "base",
        device: str = "auto",
        language: str = "auto",
        task: str = "transcribe",
        model_path: Optional[str] = None,
        **_kwargs: Any,
    ):
        req_dev = (device or "auto").strip().lower()
        if req_dev == "auto" or (req_dev == "cuda" and not _cuda_available()):
            self.device = "cuda" if (req_dev != "cpu" and _cuda_available()) else "cpu"
        else:
            self.device = req_dev
        self.language = (language or "auto").strip().lower()
        self.task = normalize_whisper_task(task)
        self.last_detected_language = "en"
        self._cpu_threads = min(8, max(2, os.cpu_count() or 4))
        self._model_lock = threading.RLock()
        self.model_size = normalize_whisper_model_name(model_size)
        self.loaded_model_size: str = ""
        self._legacy_model_path = model_path
        self.early_pause_ms = float(_kwargs.get("early_pause_ms", 250.0))
        self.enable_early_transcription = bool(_kwargs.get("enable_early_transcription", True))
        self.last_early_hit = False
        self.early_hits = 0
        self.early_discards = 0

        if webrtcvad:
            self.vad = webrtcvad.Vad(2)  # Balanced aggressiveness + RMS gate rejects room hum
        else:
            self.vad = None
            logger.warning("webrtcvad not installed. STT will rely on RMS gating.")

        if not WhisperModel:
            logger.error("faster-whisper not installed. STT will not function.")
            self.model = None
            return

        self.model = self._load_with_fallbacks(self.model_size)
        if self.model is not None:
            logger.info(f"STT model '{self.loaded_model_size}' loaded on {self.device}.")

    def _load_single_model(self, candidate: str):
        compute = "float16" if self.device == "cuda" else "int8"
        logger.info(f"Loading faster-whisper ({candidate}) on {self.device} for STT...")
        try:
            return WhisperModel(
                candidate,
                device=self.device,
                compute_type=compute,
                cpu_threads=self._cpu_threads,
            )
        except Exception as e:
            if self.device != "cpu":
                logger.warning(f"Failed to load Whisper STT on {self.device} ({e}), falling back to CPU...")
                self.device = "cpu"
                return WhisperModel(
                    candidate,
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=self._cpu_threads,
                )
            raise

    def _load_with_fallbacks(self, requested_size: str):
        candidates: List[str] = []
        for c in (requested_size, "small", "base", "base.en", "tiny", "tiny.en"):
            if c and c not in candidates:
                candidates.append(c)
        for candidate in candidates:
            try:
                loaded = self._load_single_model(candidate)
                self.loaded_model_size = candidate
                return loaded
            except Exception as e:
                logger.warning(f"STT model {candidate} load failed: {e}")
        return None

    def set_model(self, model_size: str) -> Tuple[bool, str]:
        """Hot-swap the active faster-whisper model cleanly without dropping the previous model on error."""
        target = normalize_whisper_model_name(model_size)
        if target == self.loaded_model_size and self.model is not None:
            self.model_size = target
            return True, target
        if not WhisperModel:
            return False, "faster-whisper is not installed"
        try:
            loaded = self._load_single_model(target)
            with self._model_lock:
                self.model = loaded
                self.model_size = target
                self.loaded_model_size = target
            logger.info(f"Switched Whisper STT model to '{target}' on {self.device}.")
            return True, target
        except Exception as exc:
            logger.warning(f"Failed to switch STT model to '{target}': {exc}")
            return False, str(exc)

    def set_language(self, language: str):
        self.language = (language or "auto").strip().lower()

    def set_task(self, task: str) -> str:
        """Set Whisper decoding mode: 'transcribe' (keep language) or 'translate' (to English)."""
        self.task = normalize_whisper_task(task)
        return self.task

    def _capture_segment(
        self,
        audio_stream,
        timeout=22,
        silence_limit=1.05,
        should_stop_callback=None,
        on_partial_pcm=None,
        partial_interval_sec: float = 0.85,
        early_transcriber: Optional[EarlyPauseTranscriber] = None,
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
        last_partial_ts = time.time()
        partial_step = max(0.35, float(partial_interval_sec or 0.85))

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
                    if early_transcriber is not None:
                        early_transcriber.invalidate_on_resumed_speech()
                    silence_counter = 0
                    voiced_frames += 1
                    if not is_speaking:
                        is_speaking = True
                        speech_frames.extend(pre_roll)
                        last_partial_ts = time.time()
                    speech_frames.append(frame)
                    if callable(on_partial_pcm) and voiced_frames >= 36:
                        now_ts = time.time()
                        if (now_ts - last_partial_ts) >= partial_step:
                            last_partial_ts = now_ts
                            try:
                                snap = b"".join(speech_frames[-320:])
                                on_partial_pcm(snap)
                            except Exception:
                                pass
                else:
                    if is_speaking:
                        speech_frames.append(frame)
                        silence_counter += 1
                        if early_transcriber is not None and voiced_frames >= 7:
                            silence_ms = silence_counter * frame_duration_ms
                            if silence_ms >= early_transcriber.pause_ms:
                                early_transcriber.maybe_start(
                                    pcm_bytes=b"".join(speech_frames),
                                    voiced_frames=voiced_frames,
                                    silence_ms=silence_ms,
                                )
                        # Short commands stop briskly; longer multi-clause speech gets extra pause headroom
                        active_threshold = long_silence_frames if voiced_frames >= 100 else base_silence_frames
                        if silence_counter > active_threshold:
                            return b''.join(speech_frames)
                    else:
                        pre_roll.append(frame)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)

        return b''.join(speech_frames) if voiced_frames >= 7 else b""

    def listen(
        self,
        audio_stream,
        timeout=22,
        silence_limit=1.05,
        should_stop_callback=None,
        on_processing_callback=None,
        on_continuation_callback=None,
        on_partial_callback=None,
        partial_interval_sec: float = 0.85,
    ):
        """
        Listen for a command and transcribe quickly, extending once automatically if a
        mid-sentence pause leaves the utterance truncated (e.g. ending with 'and', 'open', 'make').
        Optionally emits incremental live speech transcripts via `on_partial_callback`.
        """
        if not self.model:
            return ""

        if should_stop_callback and should_stop_callback():
            return ""

        if not audio_stream.start():
            return ""
        audio_stream.clear_buffer()

        partial_state: Dict[str, Any] = {
            "busy": False,
            "barge_in": False,
            "last_text": "",
            "lock": threading.Lock(),
            "worker": None,
        }

        def _dispatch_partial(pcm_snap: bytes) -> None:
            if not callable(on_partial_callback) or not pcm_snap:
                return
            with partial_state["lock"]:
                if partial_state["busy"] or partial_state["barge_in"]:
                    return
                partial_state["busy"] = True

            def _run_partial() -> None:
                try:
                    txt = self.transcribe_partial(pcm_snap)
                    if txt and txt != partial_state["last_text"]:
                        partial_state["last_text"] = txt
                        res = on_partial_callback(txt)
                        if res == "BARGE_IN" or res is False:
                            partial_state["barge_in"] = True
                except Exception:
                    pass
                finally:
                    with partial_state["lock"]:
                        partial_state["busy"] = False

            t = threading.Thread(target=_run_partial, daemon=True, name="stt-partial")
            partial_state["worker"] = t
            t.start()

        def _combined_stop() -> bool:
            if partial_state["barge_in"]:
                return True
            return bool(should_stop_callback and should_stop_callback())

        logger.info("Listening for command...")
        early_transcriber: Optional[EarlyPauseTranscriber] = None
        if getattr(self, "enable_early_transcription", True):
            early_transcriber = EarlyPauseTranscriber(
                self._transcribe,
                pause_ms=getattr(self, "early_pause_ms", 250.0),
            )
        self.last_early_hit = False

        cap_kwargs: Dict[str, Any] = {
            "timeout": timeout,
            "silence_limit": silence_limit,
            "should_stop_callback": _combined_stop,
            "on_partial_pcm": _dispatch_partial if callable(on_partial_callback) else None,
            "partial_interval_sec": partial_interval_sec,
        }
        if early_transcriber is not None:
            cap_kwargs["early_transcriber"] = early_transcriber
        try:
            audio_bytes = self._capture_segment(audio_stream, **cap_kwargs)
        except TypeError:
            cap_kwargs.pop("early_transcriber", None)
            audio_bytes = self._capture_segment(audio_stream, **cap_kwargs)

        worker = partial_state.get("worker")
        if worker is not None and worker.is_alive():
            worker.join(timeout=0.35)
        if partial_state["barge_in"] or not audio_bytes or (should_stop_callback and should_stop_callback()):
            return ""

        # Skip Whisper & "Processing voice..." banner on brief clicks/low-energy ambient puffs
        try:
            seg_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            seg_rms = float(np.sqrt(np.mean(np.square(seg_np)))) if seg_np.size else 0.0
            if len(audio_bytes) < 3200 or seg_rms < 0.0022:
                return ""
        except Exception:
            pass

        if callable(on_processing_callback):
            try:
                on_processing_callback()
            except Exception:
                pass

        first_text = ""
        if early_transcriber is not None:
            collected = early_transcriber.collect(timeout_sec=5.5)
            self.early_discards += early_transcriber.discards
            if collected:
                first_text = collected
                self.last_early_hit = True
                self.early_hits += 1
        if not first_text:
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

    def _run_whisper_pass(
        self,
        audio_input: Any,
        lang_code: Optional[str] = None,
        initial_prompt: Optional[str] = None,
        task: Optional[str] = None,
        beam_size: Optional[int] = None,
        vad_filter: bool = False,
        for_live: bool = True,
        lock_already_held: bool = False,
    ):
        """Run one faster-whisper pass and return (text, lang, info, avg_logprob, segments)."""
        eff_task = normalize_whisper_task(task or self.task)
        eff_beam = beam_size if beam_size is not None else _default_beam_size(self.loaded_model_size or self.model_size)
        acquired = False
        if not lock_already_held:
            acquired = self._model_lock.acquire(timeout=6.0 if for_live else 30.0)
            if not acquired:
                logger.warning("Whisper STT model lock busy; skipping stalled pass.")
                return "", (lang_code or "en"), None, -99.0, []
        try:
            if not self.model:
                raise RuntimeError("Whisper STT model is not initialized")
            kw: Dict[str, Any] = {
                "beam_size": eff_beam,
                "vad_filter": vad_filter,
                "language": lang_code,
                "task": eff_task,
                "initial_prompt": initial_prompt,
                "condition_on_previous_text": False,
                "no_speech_threshold": 0.58,
            }
            if for_live:
                # Single-pass deterministic decode prevents 6x temperature-fallback CPU loops
                # and kills repetitive noise hallucinations ("2-3L of the battery...").
                kw.update(
                    {
                        "temperature": 0.0,
                        "compression_ratio_threshold": 2.2,
                        "log_prob_threshold": -1.0,
                        "repetition_penalty": 1.15,
                        "no_repeat_ngram_size": 3,
                        "max_new_tokens": 96,
                        "without_timestamps": True,
                    }
                )
            segments_iter, info = self.model.transcribe(audio_input, **kw)
            segments = [s for s in segments_iter if getattr(s, "no_speech_prob", 0.0) < 0.65]
        finally:
            if acquired:
                self._model_lock.release()
        text = " ".join(s.text for s in segments).strip()
        avg_lp = (
            sum(float(getattr(s, "avg_logprob", -1.0)) for s in segments) / len(segments)
            if segments else -99.0
        )
        detected = lang_code or str(getattr(info, "language", "en") or "en").lower()
        return text, detected.lower(), info, avg_lp, segments

    def transcribe_file_detailed(
        self,
        audio_path: str,
        language: Optional[str] = None,
        task: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Transcribe or translate an audio file cleanly using the active Whisper model."""
        if not self.model:
            return {"ok": False, "error": "Whisper STT model unavailable", "text": "", "segments": []}
        if not audio_path or not os.path.exists(audio_path):
            return {"ok": False, "error": "Audio file not found", "text": "", "segments": []}

        eff_task = normalize_whisper_task(task or self.task)
        raw_lang = (language if language is not None else self.language) or "auto"
        lang_arg = None if raw_lang.strip().lower() in ("", "auto") else raw_lang.split("-", 1)[0].lower()
        prompt = _INITIAL_PROMPTS.get(lang_arg) if (lang_arg and eff_task == "transcribe") else None

        try:
            text, detected, info, _lp, segments = self._run_whisper_pass(
                audio_path,
                lang_code=lang_arg,
                initial_prompt=prompt,
                task=eff_task,
                beam_size=_default_beam_size(self.loaded_model_size or self.model_size, for_file=True),
                vad_filter=True,
                for_live=False,
            )
            self.last_detected_language = "en" if eff_task == "translate" else (detected or "en")
            seg_rows = [
                {
                    "start": round(float(getattr(s, "start", 0.0)), 2),
                    "end": round(float(getattr(s, "end", 0.0)), 2),
                    "text": str(getattr(s, "text", "")).strip(),
                }
                for s in segments
                if str(getattr(s, "text", "")).strip()
            ]
            return {
                "ok": True,
                "text": text,
                "language": detected or "en",
                "language_probability": round(float(getattr(info, "language_probability", 0.0) or 0.0), 3),
                "duration": round(float(getattr(info, "duration", 0.0) or 0.0), 2),
                "task": eff_task,
                "model": self.loaded_model_size or self.model_size,
                "segments": seg_rows,
            }
        except Exception as exc:
            logger.error(f"Audio file transcription error: {exc}")
            return {"ok": False, "error": str(exc), "text": "", "segments": []}

    def transcribe_file(
        self,
        audio_path: str,
        language: Optional[str] = None,
        task: Optional[str] = None,
    ) -> str:
        """Transcribe an audio file and return plain text (used by Telegram voice notes & tools)."""
        res = self.transcribe_file_detailed(audio_path, language=language, task=task)
        return str(res.get("text") or "").strip()

    def transcribe_partial(self, audio_bytes: bytes) -> str:
        """Fast single-pass incremental transcription for streaming UI feedback & barge-in."""
        if not self.model or not audio_bytes:
            return ""
        if not self._model_lock.acquire(blocking=False):
            return ""
        try:
            audio_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            if audio_np.size > 96000:
                audio_np = audio_np[-96000:]
            if audio_np.size < 1600 or float(np.sqrt(np.mean(np.square(audio_np)))) < 0.0020:
                return ""
            lang_arg = None
            if self.language and self.language != "auto":
                lang_arg = self.language.split("-", 1)[0].lower()
            text, _detected, _info, _lp, _segs = self._run_whisper_pass(
                audio_np,
                lang_code=lang_arg,
                initial_prompt=_INITIAL_PROMPTS.get(lang_arg) if (lang_arg and self.task == "transcribe") else None,
                beam_size=1,
                for_live=True,
                lock_already_held=True,
            )
            if self.task == "transcribe" and contains_perso_arabic_script(text):
                return ""
            return text
        except Exception:
            return ""
        finally:
            self._model_lock.release()

    def _transcribe(self, audio_bytes):
        try:
            audio_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            if audio_np.size > 160000:
                # Cap live mic commands to the most recent 10s so noisy buffers never stall CPU Whisper
                audio_np = audio_np[-160000:]
            rms = float(np.sqrt(np.mean(np.square(audio_np)))) if audio_np.size else 0.0
            if rms < 0.0018:
                return ""

            lang_arg = None
            bcp47 = normalize_lang_tag(self.language)
            if self.language and self.language != "auto":
                lang_arg = self.language.split("-", 1)[0].lower()

            # Explicit Indic preference (mr-IN / hi-IN): try Google Web Speech first for
            # crisp Marathi+English code-switching, falling back to Whisper cleanly offline.
            if lang_arg in ("mr", "hi") and self.task == "transcribe":
                g_text = self._try_google_stt(audio_bytes, bcp47 or f"{lang_arg}-IN")
                if g_text and not contains_perso_arabic_script(g_text):
                    self.last_detected_language = lang_arg
                    logger.info(f"Heard ({lang_arg} via WebSpeech): {g_text}")
                    return g_text
                res, detected, _info, _lp, _segs = self._run_whisper_pass(
                    audio_np,
                    lang_code=lang_arg,
                    initial_prompt=_INITIAL_PROMPTS.get(lang_arg),
                )
                self.last_detected_language = detected
                if res:
                    logger.info(f"Heard ({self.last_detected_language}): {res}")
                return res

            res, detected, info, avg_lp, _segs = self._run_whisper_pass(
                audio_np,
                lang_code=lang_arg,
                initial_prompt=_INITIAL_PROMPTS.get(lang_arg) if self.task == "transcribe" else None,
            )

            # Drop obvious low-confidence noise hallucinations (e.g. 'nn' looping on mic hiss)
            if res and not lang_arg:
                if avg_lp < -1.15 and detected not in ("en", "hi", "mr"):
                    logger.info(f"Dropped low-confidence STT noise ({detected}, lp={avg_lp:.2f}): {res[:80]}")
                    return ""
                low_words = res.lower().split()
                if len(low_words) >= 8 and len(set(low_words)) <= max(2, len(low_words) // 4):
                    logger.info(f"Dropped repetitive STT hallucination ({detected}): {res[:80]}")
                    return ""

            # In auto transcribe mode, Whisper tiny/base frequently confuses Marathi/Hindi for Urdu ('ur')
            # and emits Perso-Arabic script. Redirect away from 'ur'/'ar' toward Indic or English.
            if self.task == "transcribe" and not lang_arg and (detected in _URDU_CONFUSABLE_LANGS or contains_perso_arabic_script(res)):
                if not res and rms < 0.005:
                    return ""
                probs = dict(getattr(info, "all_language_probs", None) or [])
                p_en = float(probs.get("en", 0.0))
                p_hi = float(probs.get("hi", 0.0))
                p_mr = float(probs.get("mr", 0.0))
                logger.info(
                    f"Auto STT detected '{detected}' (probs en={p_en:.2f}, hi={p_hi:.2f}, mr={p_mr:.2f}); disambiguating away from Perso-Arabic"
                )
                if p_en >= max(p_hi, p_mr) * 1.35 and p_en >= 0.20:
                    alt_res, alt_lang, _, _, _ = self._run_whisper_pass(audio_np, lang_code="en")
                    if alt_res and not contains_perso_arabic_script(alt_res):
                        res, detected = alt_res, alt_lang
                else:
                    # Prefer Marathi WebSpeech / Whisper check first when Marathi prior exists, else Hindi
                    prefer_mr = p_mr >= max(0.03, p_hi * 0.45)
                    primary_code = "mr" if prefer_mr else "hi"
                    fallback_code = "hi" if prefer_mr else "en"
                    g_alt = self._try_google_stt(audio_bytes, f"{primary_code}-IN")
                    if g_alt and not contains_perso_arabic_script(g_alt):
                        res = g_alt
                        detected = primary_code
                    else:
                        prim_txt, _, _, _, _ = self._run_whisper_pass(
                            audio_np, lang_code=primary_code, initial_prompt=_INITIAL_PROMPTS.get(primary_code)
                        )
                        if prim_txt and not contains_perso_arabic_script(prim_txt):
                            res, detected = prim_txt, primary_code
                        else:
                            fb_txt, _, _, _, _ = self._run_whisper_pass(
                                audio_np, lang_code=fallback_code, initial_prompt=_INITIAL_PROMPTS.get(fallback_code)
                            )
                            if fb_txt and not contains_perso_arabic_script(fb_txt):
                                res, detected = fb_txt, fallback_code

            self.last_detected_language = "en" if self.task == "translate" else (detected or "en")
            if res:
                logger.info(f"Heard ({self.last_detected_language}): {res}")
            return res
        except Exception as e:
            logger.error(f"Transcription error: {e}")
            return ""


# Compatibility alias for legacy VoiceSkill imports
SpeechRecognizer = SpeechToText
