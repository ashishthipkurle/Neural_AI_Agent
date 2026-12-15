"""
Voice Session State Machine

States: IDLE -> LISTENING -> THINKING -> ACTING -> SPEAKING -> IDLE
Provides a 6s follow-up window.
"""
import asyncio
import json
import logging
import threading
import time
from pathlib import Path
from typing import Any, Dict
from .events import VoiceEvents
from .audio_stream import AudioStream
from .wake_word import WakeWordEngine
from .stt import SpeechToText
from .tts import TextToSpeech
from .emotion_controller import EmotionController
from .sound_cue import play_wake_chime, play_listen_ready_chime, play_stop_chime
from agent.core.language_utils import (
    closing_reply_for_lang,
    detect_language_hint,
    followup_prompt_for_lang,
    is_casual_greeting_only,
    is_conversation_done_phrase,
    is_misunderstood_reply,
    is_question_or_conversational,
    is_unclear_stt_noise,
    is_wake_only_phrase,
    retry_prompt_for_lang,
)

logger = logging.getLogger("VoiceSession")


def load_voice_settings() -> Dict[str, Any]:
    """Read persisted voice configuration (`language`, `muted`) safely."""
    try:
        from agent.core.data_paths import resolve_writable_data_file
        cfg_path = Path(resolve_writable_data_file("voice_settings.json", "voice_settings.json"))
        if cfg_path.exists():
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def save_voice_settings(**updates: Any) -> Dict[str, Any]:
    """Merge and persist voice configuration keys atomically without dropping existing fields."""
    merged = load_voice_settings()
    for key, val in updates.items():
        if val is not None:
            merged[key] = val
    try:
        from agent.core.data_paths import resolve_writable_data_file
        cfg_path = Path(resolve_writable_data_file("voice_settings.json", "voice_settings.json"))
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(json.dumps(merged), encoding="utf-8")
    except Exception:
        pass
    return merged


class VoiceSession:
    def __init__(
        self,
        broadcast_callback=None,
        device: str = "auto",
        language: str = "auto",
        muted: bool = False,
        stt_model: str = "base",
        stt_task: str = "transcribe",
    ):
        self.events = VoiceEvents(broadcast_callback)
        self.audio = AudioStream()
        self.language = (language or "auto").strip().lower()
        
        try:
            self.wake_word = WakeWordEngine(device=device, language=self.language)
        except Exception as e:
            logger.warning(f"WakeWordEngine init with {device} failed ({e}), falling back to CPU")
            self.wake_word = WakeWordEngine(device="cpu", language=self.language)
            
        try:
            self.stt = SpeechToText(model_size=stt_model, device=device, language=self.language, task=stt_task)
        except Exception as e:
            logger.warning(f"SpeechToText init with {device} failed ({e}), falling back to CPU")
            self.stt = SpeechToText(model_size=stt_model, device="cpu", language=self.language, task=stt_task)
            
        self.tts = TextToSpeech()
        self.state = "IDLE"
        self.running = False
        self.is_muted = bool(muted)
        self._restore_mute_after_manual_wake = False
        self.thread = None
        
        self.last_interaction_time = 0
        self.follow_up_window = 0.0
        self.on_command_callback = None
        self.on_cancel_callback = None
        self._state_entered_time = time.time()
        self._keep_acting = False
        self._speech_cancel = False
        self._turn_cancelled = False
        self._wake_interrupt = False
        self._pending_wake_command = ""
        self._in_followup_mode = False
        self._followup_reply_preview = ""
        self._active_command = ""
        self._last_reply_preview = ""
        self._last_spoken_lang = "en-GB"
        self._turn_counter = 0
        self._current_turn_id = ""
        self._missed_retries = 0
        self._max_missed_retries = 2
        self._last_long_greeting_ts = 0.0
        self._pending_loop_prompt = ""
        self._pending_loop_mode = ""
        self._speech_queue = None
        self._speech_queue_loop = None
        self._speech_worker_task = None

    def set_language(self, language: str):
        """Update voice recognition/reply language preference ('auto', 'en', 'hi', 'mr', etc.)."""
        self.language = (language or "auto").strip().lower()
        if hasattr(self.wake_word, "set_language"):
            self.wake_word.set_language(self.language)
        if hasattr(self.stt, "set_language"):
            self.stt.set_language(self.language)

    def set_stt_model(self, model_size: str):
        """Hot-swap the active Whisper STT model cleanly."""
        if hasattr(self.stt, "set_model"):
            return self.stt.set_model(model_size)
        return False, "STT model hot-swap not supported"

    def set_stt_task(self, task: str) -> str:
        """Set Whisper STT task ('transcribe' or 'translate')."""
        if hasattr(self.stt, "set_task"):
            return self.stt.set_task(task)
        return "transcribe"

    def _next_wake_greeting(self) -> str:
        now = time.time()
        if self._last_long_greeting_ts == 0.0 or (now - self._last_long_greeting_ts) >= 3.5 * 3600:
            self._last_long_greeting_ts = now
            hour = time.localtime().tm_hour
            if 5 <= hour < 12:
                return "Good morning, sir."
            elif 12 <= hour < 17:
                return "Good afternoon, sir."
            return "Good evening, sir."
        return "Yes, sir?"

    def trigger_manual_wake(self, command_text: str = ""):
        """Manually wake Indra into overlay listening (or run a command directly)."""
        self._turn_cancelled = False
        self._speech_cancel = False
        self._in_followup_mode = False
        self._missed_retries = 0
        self._pending_wake_command = (command_text or "").strip()
        was_muted = bool(self.is_muted)
        if was_muted:
            self.set_muted(False)
            # Keep background wake-word disabled once this single manual wake turn ends
            self._restore_mute_after_manual_wake = True
        self._wake_interrupt = True
        if self.state in ("THINKING", "ACTING", "SPEAKING") and not self._pending_wake_command:
            self.cancel_current_action()
            self._turn_cancelled = False
            self._restore_mute_after_manual_wake = was_muted
            self._wake_interrupt = True
        logger.info("Manual wake triggered.")

    def set_muted(self, muted: bool):
        """Enable or disable microphone capture & wake-word detection."""
        self.is_muted = bool(muted)
        self._restore_mute_after_manual_wake = False
        if self.is_muted:
            self.last_interaction_time = 0
            self.follow_up_window = 0.0
            self._in_followup_mode = False
            self._wake_interrupt = False
            self._pending_wake_command = ""
            self._pending_loop_prompt = ""
            self._pending_loop_mode = ""
            self._turn_cancelled = True
            try:
                self.audio.clear_buffer()
                self.audio.stop()
            except Exception:
                pass
            if self.state in ("LISTENING", "SPEAKING"):
                self.stop_speaking()
                if self.state in ("LISTENING", "SPEAKING"):
                    self.set_state("IDLE")
            logger.info("VoiceSession MUTED — wake words & STT disabled")
        else:
            self._turn_cancelled = False
            if not getattr(self.audio, "running", False):
                self.audio.start()
            logger.info("VoiceSession UNMUTED — listening for wake words")

    def reset_speech_cancel(self):
        """Clear cancellation flag before a new command starts."""
        self._speech_cancel = False

    def stop_speaking(self):
        """Stop active TTS audio output and drop queued real-time cues."""
        self._speech_cancel = True
        if self._speech_queue is not None:
            while not self._speech_queue.empty():
                try:
                    self._speech_queue.get_nowait()
                    self._speech_queue.task_done()
                except Exception:
                    break
        if hasattr(self.tts, "stop"):
            self.tts.stop()
        if self.state == "SPEAKING":
            self.set_state("IDLE")
        
    def set_state(self, new_state, transcript="", message="", task_id="", step="", level=None, spectrum=None):
        if self.state != new_state:
            logger.info(f"State transition: {self.state} -> {new_state}")
        self.state = new_state
        self._state_entered_time = time.time()
        lvl = level if level is not None else (self.audio.get_rms() if not self.is_muted else 0.0)
        self.events.publish(state=new_state, level=lvl, 
                            transcript=transcript, message=message, 
                            task_id=task_id, step=step, spectrum=spectrum)
        
    def start(self):
        if self.running: return
        self.running = True
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()
        
    def stop(self):
        self.running = False
        self.audio.stop()
        if self.thread:
            self.thread.join(timeout=2)
            
    def cancel_current_action(self):
        logger.info("Canceling active voice turn and execution...")
        self._turn_cancelled = True
        self._keep_acting = False
        self._in_followup_mode = False
        self._pending_wake_command = ""
        self._pending_loop_prompt = ""
        self._pending_loop_mode = ""
        self._wake_interrupt = False
        self.stop_speaking()
        try:
            play_stop_chime()
        except Exception:
            pass
        if callable(self.on_cancel_callback):
            try:
                self.on_cancel_callback()
            except Exception as exc:
                logger.debug(f"Cancel callback error: {exc}")
        self.set_state("IDLE")

    def notify_turn_complete(self, command: str, response: str):
        """
        Called after a voice-triggered command finishes executing and speaking.
        - If Indra did not understand the command, ask again in LISTENING instead of shutting down.
        - If user asked a question/conversational query, ask whether they want anything else in their
          spoken language and wait cleanly in LISTENING for the next command/question or 'no thanks'.
        """
        if not self.running or self.is_muted or self._turn_cancelled:
            self.set_state("IDLE")
            return

        detected_lang, _, _ = detect_language_hint(
            response or command,
            preferred_lang=self._last_spoken_lang or self.language,
        )
        if detected_lang:
            self._last_spoken_lang = detected_lang

        # If execution couldn't parse/understand what was asked, keep overlay active and ask again
        if is_misunderstood_reply(response):
            self._missed_retries = min(self._missed_retries + 1, self._max_missed_retries)
            retry_msg = retry_prompt_for_lang(self._last_spoken_lang, max(1, self._missed_retries))
            self._in_followup_mode = False
            self._pending_loop_mode = "retry"
            self._pending_loop_prompt = retry_msg
            self.set_state(
                "SPEAKING",
                transcript="Didn't catch that",
                message=retry_msg,
                task_id=self._current_turn_id,
                step="Didn't Catch That",
            )
            return

        if is_question_or_conversational(command, response):
            self._in_followup_mode = True
            self._missed_retries = 0
            clean_reply = " ".join((response or "").replace("*", "").replace("#", "").replace("`", "").split())
            self._followup_reply_preview = clean_reply[:240]
            self._last_reply_preview = self._followup_reply_preview
            if is_casual_greeting_only(command) or clean_reply.endswith("?"):
                play_listen_ready_chime()
                time.sleep(0.06)
                if self._turn_cancelled or self.is_muted or not self.running:
                    self.set_state("IDLE")
                    return
                self.set_state(
                    "LISTENING",
                    transcript="Ask next question or command...",
                    message=self._followup_reply_preview,
                    task_id=self._current_turn_id,
                    step="Indra Listening",
                )
            else:
                followup_q = followup_prompt_for_lang(self._last_spoken_lang)
                self._pending_loop_mode = "followup"
                self._pending_loop_prompt = followup_q
                self.set_state(
                    "SPEAKING",
                    transcript=command,
                    message=followup_q,
                    task_id=self._current_turn_id,
                    step="Indra",
                )
        else:
            self._in_followup_mode = False
            self.set_state("IDLE")

    def _begin_new_turn(self, cmd_text: str):
        self._turn_cancelled = False
        self._speech_cancel = False
        self._keep_acting = True
        self._turn_counter += 1
        self._current_turn_id = f"vt-{int(time.time() * 1000)}-{self._turn_counter}"
        self._active_command = cmd_text
        self._last_reply_preview = ""
        lang_tag, _, _ = detect_language_hint(cmd_text, preferred_lang=self.language)
        self._last_spoken_lang = lang_tag
        step_label = "Thinking..." if is_question_or_conversational(cmd_text) else "Executing Command"
        self.set_state(
            "THINKING",
            transcript=cmd_text,
            message="",
            task_id=self._current_turn_id,
            step=step_label,
        )
        if self.on_command_callback:
            self.on_command_callback(cmd_text)
        else:
            self.handle_command_mock(cmd_text)

    def _loop(self):
        self.set_state("IDLE")
        while self.running:
            if self.state == "IDLE":
                # Manual wake triggered from Alt+Space or UI
                if self._wake_interrupt:
                    self._wake_interrupt = False
                    self._turn_cancelled = False
                    self._speech_cancel = False
                    self._in_followup_mode = False
                    self._missed_retries = 0
                    play_wake_chime()
                    if self._pending_wake_command:
                        inline_cmd = self._pending_wake_command
                        self._pending_wake_command = ""
                        self._begin_new_turn(inline_cmd)
                        continue
                    greeting = self._next_wake_greeting()
                    self._turn_counter += 1
                    self._current_turn_id = f"vt-{int(time.time() * 1000)}-{self._turn_counter}"
                    self.set_state("SPEAKING", transcript=greeting, message="", task_id=self._current_turn_id, step="Indra Assistant")
                    self.tts.speak(greeting, preferred_lang=self._last_spoken_lang)
                    time.sleep(0.14)
                    if not self._turn_cancelled and not self.is_muted and self.running:
                        play_listen_ready_chime()
                        time.sleep(0.10)
                        try:
                            self.audio.clear_buffer()
                        except Exception:
                            pass
                        self.set_state("LISTENING", transcript="Listening...", message="", task_id=self._current_turn_id, step="Indra Listening")
                    continue

                if self.is_muted:
                    if getattr(self.audio, "running", False):
                        try:
                            self.audio.clear_buffer()
                            self.audio.stop()
                        except Exception:
                            pass
                    time.sleep(0.1)
                    continue

                if self._restore_mute_after_manual_wake and not self._in_followup_mode:
                    self.set_muted(True)
                    time.sleep(0.1)
                    continue

                if self.follow_up_window > 0 and (time.time() - self.last_interaction_time < self.follow_up_window):
                    self.set_state("LISTENING", transcript="Listening...", step="Indra Listening")
                    continue
                    
                # Wait for wake word ("hey indra", "hii indra", "hey bro", "hii bro", "hey sutra")
                ww = self.wake_word.listen_for_wake_word(
                    self.audio, 
                    should_pause_callback=lambda: self.state != "IDLE" or self.is_muted or not self.running or self._wake_interrupt
                )
                if self._wake_interrupt:
                    continue
                if ww and not self.is_muted:
                    self._turn_cancelled = False
                    self._speech_cancel = False
                    self._in_followup_mode = False
                    self._missed_retries = 0
                    play_wake_chime()
                    trailing_cmd = self.wake_word.extract_command_after_wake(ww)
                    if trailing_cmd:
                        logger.info(f"Inline command after wake word: '{trailing_cmd}'")
                        self._begin_new_turn(trailing_cmd)
                    else:
                        greeting = self._next_wake_greeting()
                        self._turn_counter += 1
                        self._current_turn_id = f"vt-{int(time.time() * 1000)}-{self._turn_counter}"
                        self.set_state(
                            "SPEAKING",
                            transcript=greeting,
                            message="",
                            task_id=self._current_turn_id,
                            step="Indra Assistant",
                        )
                        self.tts.speak(greeting, preferred_lang=self._last_spoken_lang)
                        time.sleep(0.14)
                        if not self._turn_cancelled and not self.is_muted and self.running:
                            play_listen_ready_chime()
                            time.sleep(0.10)
                            try:
                                self.audio.clear_buffer()
                            except Exception:
                                pass
                            self.set_state(
                                "LISTENING",
                                transcript="Listening...",
                                message="",
                                task_id=self._current_turn_id,
                                step="Indra Listening",
                            )
            
            elif self.state == "LISTENING":
                if self.is_muted or self._turn_cancelled:
                    self.set_state("IDLE")
                    continue
                in_followup = self._in_followup_mode
                partial_buf = {"text": ""}

                def _on_transcribing():
                    if not self._turn_cancelled and not self.is_muted:
                        self.set_state(
                            "THINKING",
                            transcript=partial_buf["text"] or "Processing voice...",
                            message="",
                            task_id=self._current_turn_id,
                            step="Understanding...",
                        )

                def _on_continuing(prefix_text: str):
                    partial_buf["text"] = prefix_text
                    if not self._turn_cancelled and not self.is_muted:
                        self.set_state(
                            "LISTENING",
                            transcript=f"{prefix_text}...",
                            message="",
                            task_id=self._current_turn_id,
                            step="Listening...",
                        )

                command = self.stt.listen(
                    self.audio,
                    timeout=11 if in_followup else 22,
                    silence_limit=0.95 if in_followup else 1.05,
                    should_stop_callback=lambda: self.is_muted or not self.running or self._turn_cancelled,
                    on_processing_callback=_on_transcribing,
                    on_continuation_callback=_on_continuing,
                )
                if self.is_muted or self._turn_cancelled or not self.running:
                    self.set_state("IDLE")
                    continue

                if command and is_wake_only_phrase(command):
                    play_listen_ready_chime()
                    self.set_state(
                        "LISTENING",
                        transcript="Yes, sir? Listening...",
                        message="",
                        task_id=self._current_turn_id,
                        step="Indra Listening",
                    )
                    continue

                if command and is_conversation_done_phrase(command):
                    if in_followup:
                        closing = closing_reply_for_lang(self._last_spoken_lang)
                        self.set_state("SPEAKING", transcript=command, message=closing, task_id=self._current_turn_id, step="Indra")
                        self.tts.speak(closing, preferred_lang=self._last_spoken_lang)
                    self._in_followup_mode = False
                    self.set_state("IDLE")
                    continue

                if not command or is_unclear_stt_noise(command):
                    # In quiet follow-up after an answer, silence simply ends cleanly
                    if in_followup and not command:
                        self._in_followup_mode = False
                        self.set_state("IDLE")
                        continue
                    self._missed_retries += 1
                    if self._missed_retries <= self._max_missed_retries:
                        retry_msg = retry_prompt_for_lang(self._last_spoken_lang, self._missed_retries)
                        self.set_state(
                            "SPEAKING",
                            transcript="Didn't catch that",
                            message=retry_msg,
                            task_id=self._current_turn_id,
                            step="Didn't Catch That",
                        )
                        self.tts.speak(retry_msg, preferred_lang=self._last_spoken_lang)
                        time.sleep(0.16)
                        try:
                            self.audio.clear_buffer()
                        except Exception:
                            pass
                        if not self._turn_cancelled and not self.is_muted and self.running:
                            play_listen_ready_chime()
                            time.sleep(0.10)
                            try:
                                self.audio.clear_buffer()
                            except Exception:
                                pass
                            self.set_state(
                                "LISTENING",
                                transcript="Ask next question or command..." if in_followup else "Listening...",
                                message=self._followup_reply_preview if in_followup else "",
                                task_id=self._current_turn_id,
                                step="Indra Listening",
                            )
                        continue
                    self._in_followup_mode = False
                    play_stop_chime()
                    self.set_state("IDLE")
                    continue

                # Clear spoken command received
                self._in_followup_mode = False
                self._missed_retries = 0
                self._begin_new_turn(command)
                    
            elif self.state in ["THINKING", "ACTING", "SPEAKING"]:
                pending_prompt = getattr(self, "_pending_loop_prompt", "")
                if pending_prompt:
                    pending_mode = getattr(self, "_pending_loop_mode", "followup")
                    self._pending_loop_prompt = ""
                    self._pending_loop_mode = ""
                    if self._turn_cancelled or self.is_muted or not self.running:
                        self.set_state("IDLE")
                        continue
                    try:
                        self.tts.speak(pending_prompt, preferred_lang=self._last_spoken_lang)
                    except Exception:
                        pass
                    time.sleep(0.16)
                    try:
                        self.audio.clear_buffer()
                    except Exception:
                        pass
                    if not self._turn_cancelled and not self.is_muted and self.running:
                        play_listen_ready_chime()
                        time.sleep(0.10)
                        try:
                            self.audio.clear_buffer()
                        except Exception:
                            pass
                        self.set_state(
                            "LISTENING",
                            transcript="Please say your command..." if pending_mode == "retry" else "Ask next question or command...",
                            message=pending_prompt if pending_mode == "followup" else "",
                            task_id=self._current_turn_id,
                            step="Indra Listening",
                        )
                    else:
                        self.set_state("IDLE")
                    continue
                # If stuck in THINKING/ACTING for > 75s without progress, reset to IDLE & cancel stalled work
                if self.state in ["THINKING", "ACTING"] and hasattr(self, "_state_entered_time"):
                    if time.time() - self._state_entered_time > 75.0:
                        logger.warning(f"Voice state '{self.state}' timed out after 75s, resetting to IDLE")
                        self.cancel_current_action()
                time.sleep(0.1)

    def handle_command_mock(self, command):
        """Mock handler for CLI testing."""
        time.sleep(1) # Thinking...
        self.set_state("SPEAKING")
        self.tts.speak(f"Echoing: {command}")
        self.last_interaction_time = time.time()
        self.set_state("IDLE")
        
    async def speak(self, text, emotion=None, wait=True, suppress_sync=False, preferred_lang=None):
        """Non-blocking TTS playback with real-time FFT spectrum broadcast and multilingual routing."""
        if not text or not str(text).strip() or self._speech_cancel or self._turn_cancelled:
            if self.state == "SPEAKING":
                self.set_state("IDLE", level=0.0)
            return
        my_turn_id = self._current_turn_id
        speech_gen = getattr(self, "_speech_generation", 0) + 1
        self._speech_generation = speech_gen
        clean_preview = " ".join(str(text).replace("*", "").replace("#", "").replace("`", "").split())[:220]
        self._last_reply_preview = clean_preview
        lang_hint = preferred_lang or detect_language_hint(text, preferred_lang=self._last_spoken_lang or self.language)[0]
        self.set_state(
            "SPEAKING",
            level=0.15,
            transcript=self._active_command,
            message=clean_preview,
            task_id=my_turn_id,
            step="Indra",
        )
        try:
            def _on_level(rms: float, spectrum: list):
                if self.state == "SPEAKING" and getattr(self, "_speech_generation", 0) == speech_gen:
                    self.events.publish(state="SPEAKING", level=rms, spectrum=spectrum)

            if emotion:
                em_str = emotion.value if hasattr(emotion, "value") else str(emotion)
            else:
                ec = getattr(self, "_emotion_controller", None)
                if ec is None:
                    ec = EmotionController()
                    self._emotion_controller = ec
                em_str = ec.detect_emotion(text).value
            await asyncio.to_thread(self.tts.speak, text, em_str, True, _on_level, lang_hint)
        except Exception as tts_err:
            logger.warning(f"TTS playback failed cleanly: {tts_err}")
        finally:
            try:
                self.audio.clear_buffer()
            except Exception:
                pass
            self.last_interaction_time = time.time()
            if self.state == "SPEAKING" and getattr(self, "_speech_generation", 0) == speech_gen:
                same_turn = self._current_turn_id == my_turn_id
                self.set_state(
                    "ACTING" if (same_turn and self._keep_acting and not self._turn_cancelled) else "IDLE",
                    level=0.0,
                )

    async def _speech_worker(self):
        """Play queued real-time task cues sequentially without overlap."""
        q = self._speech_queue
        if q is None:
            return
        try:
            while True:
                try:
                    text = await asyncio.wait_for(q.get(), timeout=20.0)
                except asyncio.TimeoutError:
                    break
                try:
                    if not self._speech_cancel and text:
                        await self.speak(text, suppress_sync=True)
                except Exception as e:
                    logger.debug(f"Realtime speech error: {e}")
                finally:
                    q.task_done()
        except asyncio.CancelledError:
            pass
        finally:
            self._speech_worker_task = None

    def speak_realtime(self, text):
        """Queue a spoken cue immediately in the background as a task begins."""
        if not text or not self.tts or self._speech_cancel:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._speech_queue is None or self._speech_queue_loop is not loop:
            self._speech_queue = asyncio.Queue()
            self._speech_queue_loop = loop
            self._speech_worker_task = None
        self._speech_queue.put_nowait(text)
        if self._speech_worker_task is None or self._speech_worker_task.done():
            self._speech_worker_task = loop.create_task(self._speech_worker())

    async def drain_speech(self, timeout=12.0):
        """Wait for queued step narration to finish before speaking the final summary."""
        if self._speech_cancel or self._speech_queue is None:
            return
        if self._speech_queue.empty() and (
            self._speech_worker_task is None or self._speech_worker_task.done()
        ):
            return
        try:
            await asyncio.wait_for(self._speech_queue.join(), timeout=timeout)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            pass

    def set_busy(self, is_busy: bool):
        self._keep_acting = bool(is_busy)
        if is_busy:
            self.set_state("ACTING")
        else:
            self.set_state("IDLE")

    async def acknowledge(self):
        self.set_state("THINKING")
        # Could play a short tone, for now just state change
        await __import__("asyncio").sleep(0.1)
