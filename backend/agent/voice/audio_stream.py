"""
Audio Stream Capture

Captures 16 kHz mono microphone audio using blocking `sounddevice.RawInputStream.read()`
inside a lock-protected Python reader thread (zero PortAudio CFFI callbacks).
"""
import logging
import math
import queue
import threading
from typing import Optional

import numpy as np

try:
    import sounddevice as sd
except ImportError:
    sd = None

logger = logging.getLogger("AudioStream")


class AudioStream:
    def __init__(self, sample_rate: int = 16000, block_size: int = 1600):
        self.sample_rate = int(sample_rate)
        self.block_size = int(block_size)
        self.q: "queue.Queue[bytes]" = queue.Queue(maxsize=160)
        self.running = False
        self.stream = None
        self.current_rms = 0.0
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._reader_thread: Optional[threading.Thread] = None

    def _ingest_block(self, raw_bytes: bytes) -> None:
        if raw_bytes:
            audio_data = np.frombuffer(raw_bytes, dtype=np.int16)
            if audio_data.size > 0:
                rms = math.sqrt(float(np.mean(np.square(audio_data.astype(np.float32)))))
                self.current_rms = min(rms / 32767.0, 1.0)
        if not raw_bytes:
            return
        try:
            self.q.put_nowait(raw_bytes)
        except queue.Full:
            try:
                self.q.get_nowait()
            except queue.Empty:
                pass
            try:
                self.q.put_nowait(raw_bytes)
            except queue.Full:
                pass

    def _reader_loop(self, stream) -> None:
        """Read blocking PCM blocks on the stream-owning Python thread and close cleanly on exit."""
        try:
            while not self._stop_event.is_set():
                try:
                    raw_buf, _overflowed = stream.read(self.block_size)
                    if self._stop_event.is_set():
                        break
                    self._ingest_block(bytes(raw_buf))
                except Exception as exc:
                    if not self._stop_event.is_set():
                        logger.debug(f"AudioStream read loop stopped: {exc}")
                    break
        finally:
            try:
                stream.stop()
            except Exception:
                pass
            try:
                stream.close()
            except Exception:
                pass
            with self._lock:
                if self.stream is stream:
                    self.stream = None
                    self.running = False

    def start(self) -> bool:
        if not sd:
            logger.error("sounddevice not installed. Audio capture will not function.")
            return False

        with self._lock:
            if self.running and self.stream is not None and self._reader_thread is not None and self._reader_thread.is_alive():
                return True

            if self._reader_thread is not None and self._reader_thread.is_alive():
                self.stop()

            try:
                self._stop_event.clear()
                stream = sd.RawInputStream(
                    samplerate=self.sample_rate,
                    blocksize=self.block_size,
                    dtype="int16",
                    channels=1,
                )
                stream.start()
                self.stream = stream
                self.running = True
                t = threading.Thread(
                    target=self._reader_loop,
                    args=(stream,),
                    daemon=True,
                    name="AudioStreamReader",
                )
                self._reader_thread = t
                t.start()
                logger.info("Audio stream started.")
                return True
            except Exception as e:
                logger.error(f"Failed to start audio stream: {e}")
                self.running = False
                self.stream = None
                return False

    def stop(self) -> None:
        with self._lock:
            self._stop_event.set()
            self.running = False
            thread = self._reader_thread
            self._reader_thread = None

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=1.5)

        with self._lock:
            if self.stream is not None:
                try:
                    self.stream.stop()
                except Exception:
                    pass
                try:
                    self.stream.close()
                except Exception:
                    pass
                self.stream = None
        logger.info("Audio stream stopped.")

    def get_audio_block(self, timeout=None):
        """Get the next block of audio data from the queue."""
        try:
            return self.q.get(timeout=timeout)
        except queue.Empty:
            return None

    def clear_buffer(self):
        """Clear all pending audio data in the queue."""
        with self.q.mutex:
            self.q.queue.clear()

    def get_rms(self):
        """Get current audio level."""
        return self.current_rms
