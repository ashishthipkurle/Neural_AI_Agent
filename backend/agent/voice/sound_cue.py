"""
Subtle non-blocking acoustic feedback chimes & shared blocking PCM playback
(parity with Android SutraSoundCue) without asynchronous CFFI PortAudio callbacks.
"""

import logging
import threading
from typing import Callable, Optional

import numpy as np

try:
    import sounddevice as sd
except ImportError:
    sd = None

logger = logging.getLogger("SoundCue")

_SAMPLE_RATE = 24000
_OUTPUT_LOCK = threading.Lock()


def play_pcm_blocking(
    samples: np.ndarray,
    sample_rate: int,
    stop_event: Optional[threading.Event] = None,
    on_chunk: Optional[Callable[[np.ndarray], None]] = None,
    chunk_seconds: float = 0.04,
) -> None:
    """
    Play float32 PCM samples synchronously using a callback-free blocking OutputStream.
    Avoids PortAudio CFFI foreign-thread callbacks (`0xc0000005` on Python 3.13 + cffi).
    """
    if sd is None:
        return
    arr = np.asarray(samples, dtype=np.float32)
    if arr.size == 0:
        return
    if arr.ndim == 1:
        arr = arr[:, None]
    channels = int(arr.shape[1])
    total_frames = int(arr.shape[0])
    step = max(256, int(max(8000, int(sample_rate)) * chunk_seconds))

    with _OUTPUT_LOCK:
        try:
            with sd.OutputStream(
                samplerate=int(sample_rate),
                channels=channels,
                dtype="float32",
                blocksize=step,
            ) as out:
                idx = 0
                while idx < total_frames:
                    if stop_event is not None and stop_event.is_set():
                        break
                    end = min(total_frames, idx + step)
                    chunk = np.ascontiguousarray(arr[idx:end], dtype=np.float32)
                    if on_chunk is not None:
                        try:
                            on_chunk(chunk[:, 0] if channels > 1 else chunk.ravel())
                        except Exception:
                            pass
                    out.write(chunk)
                    idx = end
        except Exception as exc:
            logger.debug(f"Audio playback skipped: {exc}")


def _synth_tone(freq_hz: float, duration_s: float, volume: float = 0.16) -> np.ndarray:
    n = max(1, int(_SAMPLE_RATE * duration_s))
    t = np.linspace(0.0, duration_s, n, endpoint=False, dtype=np.float32)
    wave = np.sin(2.0 * np.pi * freq_hz * t)
    fade = min(n // 4, int(_SAMPLE_RATE * 0.014))
    if fade > 0:
        env = np.ones(n, dtype=np.float32)
        env[:fade] = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        env[-fade:] = np.linspace(1.0, 0.0, fade, dtype=np.float32)
        wave = wave * env
    return (wave * volume).astype(np.float32)


def _play_async(samples: np.ndarray) -> None:
    if sd is None or samples.size == 0:
        return

    threading.Thread(
        target=play_pcm_blocking,
        args=(samples, _SAMPLE_RATE),
        daemon=True,
        name="VoiceSoundCue",
    ).start()


def play_wake_chime() -> None:
    """Ascending two-note wake chime when Indra wakes up."""
    gap = np.zeros(int(_SAMPLE_RATE * 0.02), dtype=np.float32)
    seq = np.concatenate([
        _synth_tone(587.33, 0.075, 0.16),  # D5
        gap,
        _synth_tone(880.00, 0.115, 0.18),  # A5
    ])
    _play_async(seq)


def play_listen_ready_chime() -> None:
    """Crisp single ping indicating mic is actively listening for command/follow-up."""
    _play_async(_synth_tone(783.99, 0.085, 0.15))  # G5


def play_stop_chime() -> None:
    """Gentle descending cue when session closes or is cancelled."""
    gap = np.zeros(int(_SAMPLE_RATE * 0.015), dtype=np.float32)
    seq = np.concatenate([
        _synth_tone(659.25, 0.06, 0.12),
        gap,
        _synth_tone(493.88, 0.09, 0.12),
    ])
    _play_async(seq)
