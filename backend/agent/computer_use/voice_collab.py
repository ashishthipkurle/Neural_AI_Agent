"""
Real-Time Voice Collaboration, Barge-In & Streaming Utterance Engine (Phases 10 & 12).

Implements Spec Part F §14 and Part G §§15-17 without coupling STT/TTS tightly to
Windows GUI execution:
- Instant deterministic voice-interruption detection bypassing LLM planning:
  stop, pause, wait, continue, resume, go back, undo, take control, cancel, explain this.
- Incremental utterance buffer & revision handling:
  recognizes unfinished instructions ("Open Chrome and search for...") and mid-stream
  corrections ("Actually, open VS Code instead") preserving safe completed context.
- Shared mixed Voice + Text conversational history so switching modalities never
  restarts or loses active task context.
"""

from __future__ import annotations

import logging
import re
import threading
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Deque, Dict, List, Optional

logger = logging.getLogger("computer_use.voice_collab")


class VoiceInterruptKind(str, Enum):
    NONE = "none"
    STOP = "stop"
    PAUSE = "pause"
    WAIT = "wait"
    CONTINUE = "continue"
    TAKE_CONTROL = "take_control"
    CANCEL = "cancel"
    UNDO = "undo"
    GO_BACK = "go_back"
    EXPLAIN_THIS = "explain_this"


@dataclass
class VoiceTurnEntry:
    id: str
    modality: str  # "voice" | "text" | "assistant" | "system"
    text: str
    timestamp_utc: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "modality": self.modality,
            "text": self.text,
            "timestamp_utc": self.timestamp_utc,
        }


_WAKE_PREFIX = r"(?:(?:hey|hi|hii|ok|okay)\s+)?(?:indra|neural|sutra|vayu)[,\s]+"
_EMERGENCY_PATTERNS: List[tuple[VoiceInterruptKind, re.Pattern[str]]] = [
    (VoiceInterruptKind.STOP, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:stop|halt|freeze|abort|emergency\s+stop|shut\s+up)(?:\s+now|\s+please|\s+immediately)?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.CANCEL, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:cancel(?:\s+(?:(?:that|this|the)\s+)?(?:current\s+)?task|\s+that|\s+this|\s+it)?|never\s*mind)(?:\s+please)?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.PAUSE, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:pause(?:\s+(?:this|task|automation))?|hold\s+on)(?:\s+please)?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.WAIT, re.compile(rf"^(?:{_WAKE_PREFIX})?wait(?:\s+a\s+sec|\s+a\s+moment|\s+please)?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.TAKE_CONTROL, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:take\s+control|i(?:'ll| will)\s+take\s+over|let\s+me\s+do\s+it|my\s+turn)[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.CONTINUE, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:continue|resume|go\s+ahead|proceed|keep\s+going)(?:\s+please)?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.UNDO, re.compile(rf"^(?:{_WAKE_PREFIX})?undo(?:\s+(?:that|last\s+action))?[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.GO_BACK, re.compile(rf"^(?:{_WAKE_PREFIX})?go\s+back[!.]*$", re.IGNORECASE)),
    (VoiceInterruptKind.EXPLAIN_THIS, re.compile(rf"^(?:{_WAKE_PREFIX})?(?:explain\s+this|what\s+is\s+this|what\s+are\s+you\s+doing)[?!.]*$", re.IGNORECASE)),
]

_INCOMPLETE_TRAILING_RE = re.compile(
    r"(?:\.\.\.|,\s*$|\b(?:and|or|then|for|to|into|in|on|with|about|saying|named|called)$)",
    re.IGNORECASE,
)

_REVISION_PREFIX_RE = re.compile(
    r"^(?:actually|no\s*,?\s*wait|wait\s*,?\s*instead|scratch\s+that|correction|instead)[,:]?\s+(.+)$",
    re.IGNORECASE,
)


def classify_voice_interrupt(utterance: str) -> VoiceInterruptKind:
    """Fast deterministic interrupt check bypassing any LLM call (<0.1ms)."""
    clean = " ".join((utterance or "").strip().split())
    if not clean:
        return VoiceInterruptKind.NONE
    for kind, pat in _EMERGENCY_PATTERNS:
        if pat.match(clean):
            return kind
    return VoiceInterruptKind.NONE


class VoiceCollabController:
    """
    Coordinates mixed Voice + Text collaboration, streaming partial utterance merging,
    revisions, and instant interrupt commands against ComputerUseCoordinator.
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._turns: Deque[VoiceTurnEntry] = deque(maxlen=40)
        self._partial_buffer: str = ""
        self._last_complete_utterance: str = ""
        self._listening_active: bool = False

    def record_turn(self, modality: str, text: str) -> VoiceTurnEntry:
        entry = VoiceTurnEntry(id=f"turn-{uuid.uuid4().hex[:8]}", modality=modality, text=text.strip())
        with self._lock:
            self._turns.append(entry)
        return entry

    def get_conversation(self) -> List[Dict[str, Any]]:
        with self._lock:
            return [t.to_dict() for t in self._turns]

    def set_listening(self, active: bool) -> None:
        with self._lock:
            self._listening_active = bool(active)

    def ingest_partial_utterance(self, partial_text: str) -> Dict[str, Any]:
        """
        Process an incremental live speech chunk (Spec Part F §14).
        Example:
          1) "Open Chrome and search for..." -> extracts safe prefix launch('chrome'),
             marks remainder incomplete (never executes ambiguous search yet!).
          2) "the latest Flutter tutorials." -> combines cleanly into final complete task.
          3) "Actually, open VS Code instead." -> triggers revision / steer event.
        """
        chunk = " ".join((partial_text or "").strip().split())
        if not chunk:
            return {"status": "empty", "is_complete": False, "combined": self._partial_buffer}

        # Immediate interrupt check on partials too ("stop", "wait", "pause")
        intr = classify_voice_interrupt(chunk)
        if intr != VoiceInterruptKind.NONE:
            with self._lock:
                self._partial_buffer = ""
            return {
                "status": "interrupt",
                "interrupt": intr.value,
                "is_complete": True,
                "combined": chunk,
                "safe_early_action": None,
            }

        # Mid-stream correction ("Actually, open VS Code instead")
        m_rev = _REVISION_PREFIX_RE.match(chunk)
        if m_rev:
            revised = m_rev.group(1).strip()
            revised = re.sub(r"\s+instead[.!]*$", "", revised, flags=re.IGNORECASE).strip()
            with self._lock:
                self._partial_buffer = revised
            return {
                "status": "revised",
                "interrupt": VoiceInterruptKind.NONE.value,
                "is_complete": not bool(_INCOMPLETE_TRAILING_RE.search(revised)),
                "combined": revised,
                "revision_of": self._last_complete_utterance or None,
                "safe_early_action": None,
            }

        with self._lock:
            if self._partial_buffer and not chunk.lower().startswith(self._partial_buffer.lower()):
                base = self._partial_buffer.rstrip("., ")
                combined = f"{base} {chunk}".strip()
            else:
                combined = chunk
            incomplete = bool(_INCOMPLETE_TRAILING_RE.search(chunk))
            if incomplete:
                self._partial_buffer = combined
            else:
                self._partial_buffer = ""
                self._last_complete_utterance = combined

        # Safe early preparation detection + Decider intent_complete trigger (act_threshold=0.7)
        early_app: Optional[str] = None
        if incomplete:
            m_open = re.match(r"^(?:open|launch|start)\s+([a-z0-9_.\-]+)\s+and\b", combined, re.IGNORECASE)
            if m_open:
                early_app = m_open.group(1).strip().lower()

        gate_info: Dict[str, Any] = {
            "addressed_to_agent": True,
            "intent_complete": not incomplete,
            "act_confidence": 0.9 if not incomplete else 0.35,
            "utterance_kind": "command",
            "early_trigger": False,
        }
        try:
            from agent.computer_use.decider import ACT_THRESHOLD, FastLocalDecider

            dec = FastLocalDecider().evaluate_partial(combined, continuous_ambient=False)
            gate_info = {
                "addressed_to_agent": dec.addressed_to_agent,
                "intent_complete": dec.intent_complete,
                "act_confidence": round(float(dec.act_confidence), 3),
                "utterance_kind": dec.utterance_kind,
                "early_trigger": bool(
                    dec.addressed_to_agent and dec.intent_complete and dec.act_confidence >= ACT_THRESHOLD
                ),
            }
        except Exception:
            pass

        return {
            "status": "partial" if incomplete else "complete",
            "interrupt": VoiceInterruptKind.NONE.value,
            "is_complete": not incomplete,
            "combined": combined,
            "safe_early_action": {"action_type": "launch_app", "params": {"app": early_app}} if early_app else None,
            **gate_info,
        }

    def clear_partial(self) -> None:
        with self._lock:
            self._partial_buffer = ""

    def get_state(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "listening_active": self._listening_active,
                "partial_buffer": self._partial_buffer,
                "last_complete_utterance": self._last_complete_utterance,
                "recent_turns": [t.to_dict() for t in list(self._turns)[-15:]],
            }
