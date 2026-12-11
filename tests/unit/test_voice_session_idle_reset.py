"""Unit tests verifying VoiceSession.speak always exits SPEAKING back to IDLE cleanly."""

import asyncio
from unittest.mock import MagicMock, patch

from agent.voice.session import VoiceSession


def _make_lightweight_session(published_states):
    with patch("agent.voice.session.AudioStream") as mock_audio, \
         patch("agent.voice.session.WakeWordEngine"), \
         patch("agent.voice.session.SpeechToText"), \
         patch("agent.voice.session.TextToSpeech") as mock_tts:
        mock_audio.return_value.get_rms.return_value = 0.0
        vs = VoiceSession(broadcast_callback=None, device="cpu", language="en", muted=True)
        vs.tts = mock_tts.return_value
        vs.events.publish = lambda **kw: published_states.append(kw.get("state"))
        return vs


def test_speak_transitions_back_to_idle_even_if_tts_raises():
    states = []
    vs = _make_lightweight_session(states)
    vs.tts.speak.side_effect = RuntimeError("TTS device offline")

    asyncio.run(vs.speak("Good afternoon, sir.", suppress_sync=True))

    assert states[0] == "SPEAKING"
    assert states[-1] == "IDLE"
    assert vs.state == "IDLE"


def test_speak_resets_stuck_speaking_when_cancelled_early():
    states = []
    vs = _make_lightweight_session(states)
    vs.state = "SPEAKING"
    vs._speech_cancel = True

    asyncio.run(vs.speak("Test reply", suppress_sync=True))

    assert vs.state == "IDLE"
    assert "IDLE" in states


def test_speak_resets_to_idle_even_if_turn_id_shifted():
    states = []
    vs = _make_lightweight_session(states)
    vs._current_turn_id = "turn-1"

    def fake_speak(*_args, **_kwargs):
        # Simulate another turn bumping _current_turn_id mid-speech
        vs._current_turn_id = "turn-2"

    vs.tts.speak.side_effect = fake_speak

    asyncio.run(vs.speak("Good afternoon, sir.", suppress_sync=True))

    assert vs.state == "IDLE"
    assert states[-1] == "IDLE"
