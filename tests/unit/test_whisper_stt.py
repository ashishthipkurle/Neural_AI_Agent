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
