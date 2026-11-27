"""
Voice Session State Machine

States: IDLE -> LISTENING -> THINKING -> ACTING -> SPEAKING -> IDLE
Provides a 6s follow-up window.
"""
import asyncio
import logging
import threading
import time
from .events import VoiceEvents
from .audio_stream import AudioStream
from .wake_word import WakeWordEngine
from .stt import SpeechToText
from .tts import TextToSpeech
from .emotion_controller import EmotionController

logger = logging.getLogger("VoiceSession")

class VoiceSession:
    def __init__(self, broadcast_callback=None, device="cuda"):
        self.events = VoiceEvents(broadcast_callback)
        self.audio = AudioStream()
        
        try:
            self.wake_word = WakeWordEngine(device=device)
        except Exception as e:
            logger.warning(f"WakeWordEngine init with {device} failed ({e}), falling back to CPU")
            self.wake_word = WakeWordEngine(device="cpu")
            
        try:
            self.stt = SpeechToText(device=device)
        except Exception as e:
            logger.warning(f"SpeechToText init with {device} failed ({e}), falling back to CPU")
            self.stt = SpeechToText(device="cpu")
            
        self.tts = TextToSpeech()
        self.state = "IDLE"
        self.running = False
        self.is_muted = True  # Synced with UI: mic OFF by default until user enables mic
        self.thread = None
        
        # Explicit wake-word activation by default (no unprompted room listening)
        self.last_interaction_time = 0
        self.follow_up_window = 0.0
        self.on_command_callback = None
        self._state_entered_time = time.time()
        self._keep_acting = False
        self._speech_cancel = False
        self._speech_queue = None
        self._speech_queue_loop = None
        self._speech_worker_task = None

    def set_muted(self, muted: bool):
        """Enable or disable microphone capture & wake-word detection."""
        self.is_muted = bool(muted)
        if self.is_muted:
            self.last_interaction_time = 0
            try:
                self.audio.clear_buffer()
                self.audio.stop()
            except Exception:
                pass
            if self.state == "LISTENING":
                self.set_state("IDLE")
            logger.info("VoiceSession MUTED — wake words & STT disabled")
        else:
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
        logger.info("Canceling current action...")
        self.stop_speaking()
        self.set_state("IDLE")

    def _loop(self):
        self.set_state("IDLE")
        while self.running:
            if self.state == "IDLE":
                # Only hear audio/wake words when mic is ON
                if self.is_muted:
                    time.sleep(0.1)
                    continue

                if self.follow_up_window > 0 and (time.time() - self.last_interaction_time < self.follow_up_window):
                    self.set_state("LISTENING")
                    continue
                    
                # Wait for wake word ("hey indra", "hii indra", "hey bro", "hii bro")
                ww = self.wake_word.listen_for_wake_word(
                    self.audio, 
                    should_pause_callback=lambda: self.state != "IDLE" or self.is_muted or not self.running
                )
                if ww and not self.is_muted:
                    trailing_cmd = self.wake_word.extract_command_after_wake(ww)
                    if trailing_cmd:
                        logger.info(f"Inline command after wake word: '{trailing_cmd}'")
                        self.set_state("THINKING", transcript=trailing_cmd)
                        if self.on_command_callback:
                            self.on_command_callback(trailing_cmd)
                        else:
                            self.handle_command_mock(trailing_cmd)
                    else:
                        self.set_state("LISTENING", transcript=ww)
            
            elif self.state == "LISTENING":
                if self.is_muted:
                    self.set_state("IDLE")
                    continue
                command = self.stt.listen(
                    self.audio,
                    timeout=12,
                    should_stop_callback=lambda: self.is_muted or not self.running,
                )
                if command and not self.is_muted:
                    cmd_lower = command.lower().strip()
                    if cmd_lower in ["stop", "cancel", "nevermind", "never mind", "stop listening"]:
                        self.set_state("IDLE")
                        continue
                    
                    self.set_state("THINKING", transcript=command)
                    if self.on_command_callback:
                        self.on_command_callback(command)
                    else:
                        self.handle_command_mock(command)
                else:
                    self.set_state("IDLE")
                    
            elif self.state in ["THINKING", "ACTING", "SPEAKING"]:
                # If stuck in THINKING/ACTING for > 30s without progress, reset to IDLE so listening resumes
                if self.state in ["THINKING", "ACTING"] and hasattr(self, "_state_entered_time"):
                    if time.time() - self._state_entered_time > 30.0:
                        logger.warning(f"Voice state '{self.state}' timed out after 30s, resetting to IDLE")
                        self.set_state("IDLE")
                time.sleep(0.1)

    def handle_command_mock(self, command):
        """Mock handler for CLI testing."""
        time.sleep(1) # Thinking...
        self.set_state("SPEAKING")
        self.tts.speak(f"Echoing: {command}")
        self.last_interaction_time = time.time()
        self.set_state("IDLE")
        
    async def speak(self, text, emotion=None, wait=True, suppress_sync=False):
        """Non-blocking TTS playback with real-time FFT spectrum broadcast to UI."""
        if not text or not str(text).strip():
            return
        self.set_state("SPEAKING", level=0.15)
        try:
            def _on_level(rms: float, spectrum: list):
                if self.state == "SPEAKING":
                    self.events.publish(state="SPEAKING", level=rms, spectrum=spectrum)

            if emotion:
                em_str = emotion.value if hasattr(emotion, "value") else str(emotion)
            else:
                ec = getattr(self, "_emotion_controller", None)
                if ec is None:
                    ec = EmotionController()
                    self._emotion_controller = ec
                em_str = ec.detect_emotion(text).value
            await asyncio.to_thread(self.tts.speak, text, em_str, True, _on_level)
        finally:
            try:
                self.audio.clear_buffer()
            except Exception:
                pass
            self.last_interaction_time = time.time()
            self.set_state("ACTING" if self._keep_acting else "IDLE", level=0.0)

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
