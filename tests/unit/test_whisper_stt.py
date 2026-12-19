import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.voice import stt as stt_mod
from agent.voice import wake_word as wake_mod
from agent.voice.stt import (
    SpeechRecognizer,
    SpeechToText,
    WHISPER_STT_MODELS,
    normalize_whisper_model_name,
    normalize_whisper_task,
)


def _write_dummy_wav(path: Path, seconds: float = 0.25, rate: int = 16000) -> None:
    frames = b"\x00\x00" * int(rate * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(frames)


class _FakeWhisperModel:
    calls = []
    fail_on_sizes = set()

    def __init__(self, model_size, device="cpu", compute_type="int8", cpu_threads=4):
        if model_size in self.fail_on_sizes:
            raise RuntimeError(f"cannot load {model_size}")
        self.model_size = model_size
        self.device = device
        self.compute_type = compute_type
        self.cpu_threads = cpu_threads

    def transcribe(self, audio_input, **kwargs):
        self.calls.append((self.model_size, kwargs))
        segs = [
            SimpleNamespace(start=0.0, end=1.2, text=" Hello from Whisper", no_speech_prob=0.05, avg_logprob=-0.2)
        ]
        info = SimpleNamespace(
            language=kwargs.get("language") or ("en" if kwargs.get("task") == "translate" else "hi"),
            language_probability=0.94,
            duration=1.2,
            all_language_probs=[("hi", 0.94), ("en", 0.05)],
        )
        return iter(segs), info


def test_whisper_model_normalization_and_catalog():
    ids = [m["id"] for m in WHISPER_STT_MODELS]
    assert {"tiny", "base", "small", "medium", "turbo", "large-v3"}.issubset(set(ids))
    assert normalize_whisper_model_name("large-v3-turbo") == "turbo"
    assert normalize_whisper_model_name("whisper-turbo") == "turbo"
    assert normalize_whisper_model_name("large") == "large-v3"
    assert normalize_whisper_model_name("SMALL") == "small"
    assert normalize_whisper_task("translate") == "translate"
    assert normalize_whisper_task("TRANSCRIBE") == "transcribe"
    assert normalize_whisper_task("unknown") == "transcribe"
    assert SpeechRecognizer is SpeechToText


def test_cuda_probe_uses_ctranslate2_without_torch(monkeypatch):
    monkeypatch.setitem(sys.modules, "ctranslate2", SimpleNamespace(get_cuda_device_count=lambda: 1))
    assert stt_mod._cuda_available() is True
    assert wake_mod._cuda_available() is True

    monkeypatch.setitem(sys.modules, "ctranslate2", SimpleNamespace(get_cuda_device_count=lambda: 0))
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False)))
    assert stt_mod._cuda_available() is False
    assert wake_mod._cuda_available() is False


def test_stt_hotswap_translate_and_file_transcription(monkeypatch, tmp_path):
    _FakeWhisperModel.calls = []
    _FakeWhisperModel.fail_on_sizes = set()
    monkeypatch.setattr(stt_mod, "WhisperModel", _FakeWhisperModel)

    engine = SpeechToText(model_size="base", device="cpu", language="auto", model_path="legacy_ignored")
    assert engine.loaded_model_size == "base"

    # Switch to small cleanly
    ok, loaded = engine.set_model("small")
    assert ok is True
    assert loaded == "small"
    assert engine.loaded_model_size == "small"

    # Failed hot-swap keeps current working model intact
    _FakeWhisperModel.fail_on_sizes = {"turbo"}
    ok_fail, err = engine.set_model("large-v3-turbo")
    assert ok_fail is False
    assert "turbo" in err
    assert engine.loaded_model_size == "small"

    # Translate + file transcription
    wav_path = tmp_path / "sample.wav"
    _write_dummy_wav(wav_path)
    engine.set_task("translate")
    res = engine.transcribe_file_detailed(str(wav_path))
    assert res["ok"] is True
    assert res["text"] == "Hello from Whisper"
    assert res["task"] == "translate"
    assert res["model"] == "small"
    assert res["segments"] == [{"start": 0.0, "end": 1.2, "text": "Hello from Whisper"}]
    assert engine.transcribe_file(str(wav_path)) == "Hello from Whisper"

    # Verify call kwargs used beam_size>=2 & vad_filter=True for file transcription
    last_model, last_kwargs = _FakeWhisperModel.calls[-1]
    assert last_model == "small"
    assert last_kwargs["task"] == "translate"
    assert last_kwargs["vad_filter"] is True
    assert last_kwargs["beam_size"] == 3

    missing = engine.transcribe_file_detailed(str(tmp_path / "missing.wav"))
    assert missing["ok"] is False
    assert missing["text"] == ""


def test_live_stt_prevents_cpu_hallucination_loop_and_lock_deadlock(monkeypatch):
    import numpy as np

    class _LoopingWhisperModel:
        calls = []

        def __init__(self, model_size, device="cpu", compute_type="int8", cpu_threads=4):
            self.model_size = model_size

        def transcribe(self, audio_input, **kwargs):
            self.calls.append((len(audio_input), kwargs))
            segs = [
                SimpleNamespace(
                    start=0.0,
                    end=2.0,
                    text="2-3L of the battery. 2-3L of the battery. 2-3L of the battery. 2-3L of the battery.",
                    no_speech_prob=0.1,
                    avg_logprob=-1.35,
                )
            ]
            info = SimpleNamespace(language="nn", language_probability=0.35, duration=2.0, all_language_probs=[("nn", 0.35)])
            return iter(segs), info

    monkeypatch.setattr(stt_mod, "WhisperModel", _LoopingWhisperModel)
    engine = SpeechToText(model_size="base", device="cpu", language="auto")

    # Noisy 15-second PCM buffer gets capped to 10s (160000 samples) & repetitive 'nn' noise is dropped
    tone = (np.sin(np.linspace(0, 500, 16000 * 15)) * 4000).astype(np.int16).tobytes()
    assert engine._transcribe(tone) == ""
    n_samples, kw = _LoopingWhisperModel.calls[-1]
    assert n_samples == 160000
    assert kw["temperature"] == 0.0
    assert kw["compression_ratio_threshold"] == 2.2
    assert kw["no_repeat_ngram_size"] == 3
    assert kw["max_new_tokens"] == 96
    assert kw["without_timestamps"] is True

    # transcribe_partial MUST NOT deadlock on non-reentrant _model_lock
    part = engine.transcribe_partial(tone[: 16000 * 2 * 8])
    assert isinstance(part, str)
    assert _LoopingWhisperModel.calls[-1][0] == 96000
    assert engine._model_lock.acquire(blocking=False) is True
    engine._model_lock.release()


def test_listen_handles_rlock_without_attribute_error(monkeypatch):
    import numpy as np

    class _SimpleWhisperModel:
        def __init__(self, model_size, device="cpu", compute_type="int8", cpu_threads=4):
            self.model_size = model_size

        def transcribe(self, audio_input, **kwargs):
            segs = [SimpleNamespace(start=0.0, end=1.0, text=" Open Chrome", no_speech_prob=0.05, avg_logprob=-0.2)]
            info = SimpleNamespace(language="en", language_probability=0.98, duration=1.0, all_language_probs=[("en", 0.98)])
            return iter(segs), info

    monkeypatch.setattr(stt_mod, "WhisperModel", _SimpleWhisperModel)
    engine = SpeechToText(model_size="base", device="cpu", language="en")
    fake_pcm = (np.sin(np.linspace(0, 120, 16000)) * 5000).astype(np.int16).tobytes()
    monkeypatch.setattr(engine, "_capture_segment", lambda *a, **kw: fake_pcm)

    class _DummyAudio:
        def start(self):
            return True

        def clear_buffer(self):
            pass

    assert engine.listen(_DummyAudio(), timeout=1.0, silence_limit=0.5) == "Open Chrome"


def test_listen_collects_slow_early_transcriber_instead_of_dropping(monkeypatch):
    import time as _t
    import numpy as np

    class _SlowEarlyWhisperModel:
        def __init__(self, model_size, device="cpu", compute_type="int8", cpu_threads=4):
            self.model_size = model_size

        def transcribe(self, audio_input, **kwargs):
            _t.sleep(1.75)  # Exceeds old 1.5s collect timeout
            segs = [SimpleNamespace(start=0.0, end=1.0, text=" Open Chrome", no_speech_prob=0.05, avg_logprob=-0.2)]
            info = SimpleNamespace(language="en", language_probability=0.98, duration=1.0, all_language_probs=[("en", 0.98)])
            return iter(segs), info

    monkeypatch.setattr(stt_mod, "WhisperModel", _SlowEarlyWhisperModel)
    engine = SpeechToText(model_size="base", device="cpu", language="en")
    fake_pcm = (np.sin(np.linspace(0, 120, 16000)) * 5000).astype(np.int16).tobytes()

    def _fake_capture(stream, **kw):
        et = kw.get("early_transcriber")
        assert et is not None
        et.maybe_start(pcm_bytes=fake_pcm, voiced_frames=12, silence_ms=300.0)
        _t.sleep(0.05)
        return fake_pcm

    monkeypatch.setattr(engine, "_capture_segment", _fake_capture)

    class _DummyAudio:
        def start(self):
            return True

        def clear_buffer(self):
            pass

    got = engine.listen(_DummyAudio(), timeout=2.0, silence_limit=0.5)
    assert got == "Open Chrome"
    assert engine.last_early_hit is True



