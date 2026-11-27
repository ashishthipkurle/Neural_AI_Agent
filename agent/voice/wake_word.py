"""
Wake Word Engine

VAD-gated faster-whisper-tiny with fuzzy match on 'hey neural'/'hello neural'.
"""
import logging
import re
import time
import io
import wave
import numpy as np

try:
    import webrtcvad
except ImportError:
    webrtcvad = None

try:
    from faster_whisper import WhisperModel
except ImportError:
    WhisperModel = None

logger = logging.getLogger("WakeWord")

class WakeWordEngine:
    # Strict word-bounded wake phrase patterns covering:
    # hey/hi/hii/hello indra (and common phonetic mishears), indra, hey/hi/hii/hello bro
    _WAKE_PATTERN = re.compile(
        r'\b(?:'
        r'(?:hey|hi+|hello+|ok(?:ay)?|yo)\s+(?:indra|hindra|intra|endra|andra|indro|indri|india|in\s+dra|bro+|bruh|neural|nero)|'
        r'indra|hindra|indro|indri|heyindra|hiindra|hiiindra|'
        r'wake\s+up|start\s+listening'
        r')\b',
        re.IGNORECASE,
    )

    def __init__(self, wake_words=None, device="cuda"):
        self.wake_words = wake_words or [
            "hey indra", "hii indra", "hi indra", "hello indra", "indra",
            "hey bro", "hii bro", "hi bro", "hello bro",
            "hey neural", "hello neural", "bhava"
        ]
        self.device = device
        
        if webrtcvad:
            self.vad = webrtcvad.Vad(2)  # Aggressiveness 0-3
        else:
            self.vad = None
            logger.warning("webrtcvad not installed. Wake Word will be less efficient.")
        
        if not WhisperModel:
            logger.error("faster-whisper not installed. Wake Word will not function.")
            self.model = None
            return

        try:
            logger.info(f"Loading faster-whisper (tiny.en) on {device} for wake word...")
            self.model = WhisperModel("tiny.en", device=device, compute_type="float16" if device=="cuda" else "int8")
        except Exception as e:
            logger.warning(f"Failed to load Whisper on {device} ({e}). Falling back to CPU...")
            self.device = "cpu"
            self.model = WhisperModel("tiny.en", device="cpu", compute_type="int8")
            
        logger.info(f"faster-whisper wake word model loaded on {self.device}.")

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
            # Ignore single filler words like "please" / "uh"
            if len(trailing.split()) >= 2:
                return trailing
        return ""

    def listen_for_wake_word(self, audio_stream, should_pause_callback=None):
        if not self.model or not self.vad:
            return None

        if should_pause_callback and should_pause_callback():
            return None

        if not audio_stream.start():
            time.sleep(0.25)
            return None
        audio_stream.clear_buffer()

        frame_duration_ms = 30
        sample_rate = 16000
        frame_size = int(sample_rate * (frame_duration_ms / 1000.0) * 2) # bytes (16-bit)

        buffer = b''
        speech_frames = []
        is_speaking = False
        silence_counter = 0
        silence_threshold = 20 # approx 0.6s of silence
        
        # Pre-roll buffer to catch the beginning of words
        pre_roll = []
        pre_roll_max = 10 # 300ms

        logger.info("Listening for Wake Word...")

        while True:
            if should_pause_callback and should_pause_callback():
                return None
                
            block = audio_stream.get_audio_block(timeout=0.1)
            if block is None:
                continue

            buffer += block
            
            while len(buffer) >= frame_size:
                frame = buffer[:frame_size]
                buffer = buffer[frame_size:]
                
                try:
                    is_speech = self.vad.is_speech(frame, sample_rate)
                except Exception:
                    is_speech = False
                    
                if is_speech:
                    silence_counter = 0
                    if not is_speaking:
                        is_speaking = True
                        speech_frames.extend(pre_roll)
                    if is_speaking:
                        speech_frames.append(frame)
                else:
                    if is_speaking:
                        speech_frames.append(frame)
                        silence_counter += 1
                        if silence_counter > silence_threshold:
                            # End of utterance, transcribe
                            audio_data = b''.join(speech_frames)
                            
                            is_speaking = False
                            speech_frames = []
                            silence_counter = 0
                            pre_roll = []
                            
                            # Transcribe if long enough
                            if len(audio_data) > sample_rate * 2 * 0.4: # at least 0.4 seconds
                                text = self._transcribe(audio_data)
                                if text:
                                    if self.fuzzy_match(text):
                                        logger.info(f"Wake Word Detected: {text}")
                                        return text
                    else:
                        pre_roll.append(frame)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)
                                    
    def _transcribe(self, audio_bytes):
        try:
            audio_np = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            # Skip near-silent chunks that make Whisper hallucinate background text
            if float(np.sqrt(np.mean(np.square(audio_np)))) < 0.006:
                return ""
            segments, info = self.model.transcribe(
                audio_np,
                beam_size=1,
                language="en",
                condition_on_previous_text=False,
                no_speech_threshold=0.6,
            )
            text = " ".join([segment.text for segment in segments if getattr(segment, "no_speech_prob", 0.0) < 0.65])
            return text.strip()
        except Exception as e:
            logger.debug(f"Wake word transcription fallback: {e}")
            return ""
