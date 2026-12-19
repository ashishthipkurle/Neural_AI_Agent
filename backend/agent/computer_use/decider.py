"""Fast local Decider for continuous ambient listening and early partial triggers.

Adapted from Freefall's `audio/voice.py` + `decide/base.py`:
- Separates fast conversational/ambient gating (<1ms) from slower VLM planning.
- `addressed_to_agent`: distinguishes direct commands/questions to Indra vs
  background room chatter or phone calls during continuous listening.
- `intent_complete` + `act_threshold = 0.7`: detects when a live partial
  speech buffer has crossed the actionable threshold so preparation can start
  without waiting for long trailing silence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

from agent.computer_use.instant_commands import InstantCommandEngine
from agent.computer_use.voice_collab import VoiceInterruptKind, classify_voice_interrupt
from agent.core.language_utils import classify_voice_utterance, is_unclear_stt_noise

ACT_THRESHOLD = 0.7

_AGENT_NAME_RE = re.compile(r"\b(?:indra|neural|sutra|vayu)\b", re.IGNORECASE)

_OTHER_PERSON_ADDRESS_RE = re.compile(
    r"\b(?:hey|hi+|hello+|yo|ok(?:ay)?|sorry|excuse\s+me|tell|ask)\s+"
    r"(?:mom|dad|mama|papa|bhai|didi|bro|sis|friend|guys|everyone|everybody|someone|"
    r"sir|ma'am|doctor|teacher|boss|ashish|sweta|alka)\b",
    re.IGNORECASE,
)

_AMBIENT_CHATTER_RE = re.compile(
    r"(?:\b(?:i(?:'ll| will)\s+call\s+(?:you|him|her)\s+back|"
    r"call\s+me\s+(?:later|back)|"
    r"talk\s+to\s+(?:you|him|her)\s+later|"
    r"give\s+me\s+(?:five|two|ten)\s+minutes|"
    r"be\s+right\s+back|brb|"
    r"pass\s+me\s+(?:that|the)|"
    r"did\s+you\s+(?:eat|see\s+him|call)|"
    r"she\s+(?:said|told|asked)\s+me|"
    r"he\s+(?:said|told|asked)\s+me|"
    r"they\s+(?:were|are)\s+(?:talking|coming|leaving)|"
    r"dinner\s+is|lunch\s+is|breakfast\s+is)\b)",
    re.IGNORECASE,
)

_DIRECT_TO_AI_RE = re.compile(
    r"(?:^(?:what|why|how|who|when|where|which|explain|describe|summarize|summarise|"
    r"tell\s+me|can\s+you|could\s+you|would\s+you|please|help\s+me|"
    r"do\s+you\s+see|look\s+at|show\s+me|read\s+(?:this|that|the))\b|"
    r"\b(?:on\s+(?:my|the)\s+screen|on\s+camera|in\s+this\s+(?:page|window|chart|video)|"
    r"which\s+account|first\s+one|second\s+one|third\s+one|last\s+one)\b)",
    re.IGNORECASE,
)

_DANGLING_PARTIAL_RE = re.compile(
    r"(?:\.\.\.|,\s*$|\b(?:and|or|then|for|to|into|in|on|with|about|saying|named|called|searching|search|type|click|open|the|a|an|this|that|my|some)$)",
    re.IGNORECASE,
)


@dataclass
class VoiceGateDecision:
    addressed_to_agent: bool
    intent_complete: bool
    act_confidence: float
    utterance_kind: str  # "ignore" | "interrupt" | "instant" | "command" | "conversation"
    reason: str = ""


class FastLocalDecider:
    """Zero-latency deterministic voice gate for Skydive-style continuous sessions."""

    def __init__(self, *, act_threshold: float = ACT_THRESHOLD) -> None:
        self.act_threshold = float(act_threshold)
        self._instant_probe = InstantCommandEngine()

    def evaluate_utterance(
        self,
        text: str,
        *,
        continuous_ambient: bool = False,
        live_session: bool = False,
        expecting_followup: bool = False,
        process_name: str = "",
        window_title: str = "",
    ) -> VoiceGateDecision:
        """
        Decide whether a finalized STT utterance is addressed to Indra, whether to ignore it
        as background ambient speech, and whether it is a desktop command or natural Q&A.
        """
        clean = " ".join((text or "").strip().split())
        if not clean or is_unclear_stt_noise(clean):
            return VoiceGateDecision(
                addressed_to_agent=False,
                intent_complete=False,
                act_confidence=0.0,
                utterance_kind="ignore",
                reason="empty_or_noise",
            )

        # 1) Emergency/collaboration interrupts always win immediately
        intr = classify_voice_interrupt(clean)
        if intr != VoiceInterruptKind.NONE:
            return VoiceGateDecision(
                addressed_to_agent=True,
                intent_complete=True,
                act_confidence=1.0,
                utterance_kind="interrupt",
                reason=f"interrupt:{intr.value}",
            )

        named_agent = bool(_AGENT_NAME_RE.search(clean))
        ambient_active = bool(continuous_ambient or live_session)

        # Reject third-person / room chatter if the agent wasn't explicitly named
        if ambient_active and not named_agent:
            if _OTHER_PERSON_ADDRESS_RE.search(clean) or _AMBIENT_CHATTER_RE.search(clean):
                return VoiceGateDecision(
                    addressed_to_agent=False,
                    intent_complete=False,
                    act_confidence=0.0,
                    utterance_kind="ignore",
                    reason="ambient_side_conversation",
                )

        # 2) Instant UI command grammar (~1ms)
        if self._instant_probe.match(clean, process_name=process_name, window_title=window_title) is not None:
            return VoiceGateDecision(
                addressed_to_agent=True,
                intent_complete=True,
                act_confidence=0.95,
                utterance_kind="instant",
                reason="instant_grammar",
            )

        kind = classify_voice_utterance(clean)
        if kind == "command":
            return VoiceGateDecision(
                addressed_to_agent=True,
                intent_complete=not bool(_DANGLING_PARTIAL_RE.search(clean)),
                act_confidence=0.9,
                utterance_kind="command",
                reason="classified_command",
            )

        direct_q = bool(_DIRECT_TO_AI_RE.search(clean)) or clean.endswith("?")
        if named_agent or direct_q or not ambient_active or expecting_followup:
            # In ambient mode with no wake name and no direct question, require >=2 meaningful words
            if ambient_active and not named_agent and not direct_q and len(clean.split()) <= 2:
                return VoiceGateDecision(
                    addressed_to_agent=False,
                    intent_complete=False,
                    act_confidence=0.15,
                    utterance_kind="ignore",
                    reason="short_unaddressed_ambient_fragment",
                )
            return VoiceGateDecision(
                addressed_to_agent=True,
                intent_complete=True,
                act_confidence=0.82 if (named_agent or direct_q) else 0.72,
                utterance_kind="conversation",
                reason="direct_conversation",
            )

        return VoiceGateDecision(
            addressed_to_agent=False,
            intent_complete=False,
            act_confidence=0.2,
            utterance_kind="ignore",
            reason="unaddressed_ambient_chatter",
        )

    def evaluate_partial(
        self,
        partial_text: str,
        *,
        continuous_ambient: bool = False,
        process_name: str = "",
        window_title: str = "",
    ) -> VoiceGateDecision:
        """
        Score live partial speech for Freefall-style early `intent_complete` readiness
        against `self.act_threshold` (default 0.7).
        """
        clean = " ".join((partial_text or "").strip().split())
        if not clean or is_unclear_stt_noise(clean):
            return VoiceGateDecision(False, False, 0.0, "ignore", "empty_partial")

        intr = classify_voice_interrupt(clean)
        if intr != VoiceInterruptKind.NONE:
            return VoiceGateDecision(True, True, 1.0, "interrupt", f"partial_interrupt:{intr.value}")

        named_agent = bool(_AGENT_NAME_RE.search(clean))
        if continuous_ambient and not named_agent and (_OTHER_PERSON_ADDRESS_RE.search(clean) or _AMBIENT_CHATTER_RE.search(clean)):
            return VoiceGateDecision(False, False, 0.0, "ignore", "ambient_partial_ignored")

        if _DANGLING_PARTIAL_RE.search(clean):
            return VoiceGateDecision(True, False, 0.35, "command", "dangling_partial")

        words = clean.split()
        if self._instant_probe.match(clean, process_name=process_name, window_title=window_title) is not None:
            return VoiceGateDecision(True, True, 0.92, "instant", "partial_instant_ready")

        kind = classify_voice_utterance(clean)
        if kind == "command" and len(words) >= 2:
            # Guard trailing connector words already handled above; multi-word imperative is actionable
            return VoiceGateDecision(True, True, 0.86, "command", "partial_command_ready")

        if named_agent or _DIRECT_TO_AI_RE.search(clean):
            conf = 0.80 if len(words) >= 3 else 0.55
            return VoiceGateDecision(True, conf >= self.act_threshold, conf, "conversation", "partial_query")

        return VoiceGateDecision(
            addressed_to_agent=not continuous_ambient,
            intent_complete=False,
            act_confidence=0.4 if not continuous_ambient else 0.15,
            utterance_kind="conversation" if not continuous_ambient else "ignore",
            reason="partial_waiting",
        )
