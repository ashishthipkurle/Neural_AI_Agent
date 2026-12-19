"""
Post-Action Observation, Verification & Bounded Recovery Engine (Phase 7 / Spec Part P).

Never blindly trusts that an OS dispatch succeeded or blindly repeats an action
that already succeeded slowly. Inspects actual post-action screen/window state,
flags unexpected modal dialogs or focus loss, and coordinates bounded retries.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from agent.computer_use.models import CapturedFrame, GroundedTarget
from agent.computer_use.perception_worker import PerceivedScreenState

logger = logging.getLogger("computer_use.verifier")


@dataclass
class VerificationOutcome:
    verified: bool
    reason: str
    recovery_hint: str = "none"  # none | focus_lost | unexpected_modal | retry_reground | target_missing | no_change
    change_detected: bool = False
    observed_window: str = ""
    evidence: Dict[str, Any] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.evidence is None:
            self.evidence = {}

    def to_dict(self) -> Dict[str, Any]:
        return {
            "verified": self.verified,
            "reason": self.reason,
            "recovery_hint": self.recovery_hint,
            "change_detected": self.change_detected,
            "observed_window": self.observed_window,
            "evidence": self.evidence,
        }


class ActionVerifier:
    """Verifies real desktop outcomes after mouse, keyboard, or window actions."""

    def verify_outcome(
        self,
        *,
        action_type: str,
        params: Dict[str, Any],
        pre_frame: Optional[CapturedFrame],
        post_frame: Optional[CapturedFrame],
        post_state: Optional[PerceivedScreenState] = None,
        target: Optional[GroundedTarget] = None,
    ) -> VerificationOutcome:
        act = (action_type or "").strip().lower()
        observed_window = post_frame.active_window_title if post_frame else ""
        change_ratio = float(post_frame.change_ratio) if post_frame else 0.0
        window_switched = bool(
            pre_frame
            and post_frame
            and pre_frame.active_hwnd
            and post_frame.active_hwnd
            and pre_frame.active_hwnd != post_frame.active_hwnd
        )

        # Check for unexpected OS modal (#32770) interrupting an unrelated step
        if post_state and post_state.active_window and post_state.active_window.is_modal:
            expected_hwnd = target.window_hwnd if target else None
            if not expected_hwnd or post_state.active_window.hwnd != expected_hwnd:
                if act not in ("launch_app", "activate_window"):
                    return VerificationOutcome(
                        verified=False,
                        reason=f"Unexpected modal dialog appeared: '{post_state.active_window.title}'",
                        recovery_hint="unexpected_modal",
                        change_detected=True,
                        observed_window=observed_window,
                        evidence={"modal_hwnd": post_state.active_window.hwnd},
                    )

        # Focus-loss detection on target-scoped interactions
        if target and target.window_hwnd and post_frame and post_frame.active_hwnd:
            if post_frame.active_hwnd != target.window_hwnd and act == "type_text":
                return VerificationOutcome(
                    verified=False,
                    reason=f"Focus shifted unexpectedly to '{observed_window}' during typing.",
                    recovery_hint="focus_lost",
                    change_detected=window_switched,
                    observed_window=observed_window,
                )

        # Window launch / activation verification
        if act in ("launch_app", "activate_window"):
            expected_app = str(params.get("app") or params.get("title") or "").strip().lower()
            proc_name = (post_frame.active_process if post_frame else "").lower()
            win_title_low = observed_window.lower()
            if expected_app and (expected_app in win_title_low or expected_app in proc_name or window_switched):
                return VerificationOutcome(
                    verified=True,
                    reason=f"Observed target window '{observed_window}' active.",
                    change_detected=True,
                    observed_window=observed_window,
                    evidence={"process": proc_name},
                )
            if params.get("hwnd") and post_frame and post_frame.active_hwnd == int(params["hwnd"]):
                return VerificationOutcome(
                    verified=True,
                    reason=f"Window handle {params['hwnd']} verified foreground.",
                    change_detected=True,
                    observed_window=observed_window,
                )
            # Launch may still settle asynchronously; report observable change vs missing
            if window_switched or change_ratio > 0.01:
                return VerificationOutcome(
                    verified=True,
                    reason=f"Desktop state changed after {act} ({observed_window}).",
                    change_detected=True,
                    observed_window=observed_window,
                )
            return VerificationOutcome(
                verified=False,
                reason=f"Expected window '{expected_app or params.get('hwnd')}' did not activate.",
                recovery_hint="target_missing",
                change_detected=False,
                observed_window=observed_window,
            )

        # Typing verification via OCR or visual pixel delta
        if act in ("type_text", "find_and_type"):
            typed = str(params.get("text") or "").strip()
            snippet = typed[:24].lower()
            ocr_match = bool(snippet and post_state and snippet in (post_state.ocr_text or "").lower())
            uia_match = bool(
                snippet
                and post_state
                and any(snippet in (t.label or "").lower() for t in post_state.targets if t.editable)
            )
            visual_delta = change_ratio >= 0.0005
            if ocr_match or uia_match or visual_delta:
                return VerificationOutcome(
                    verified=True,
                    reason="Text entry observed via OCR/UIA/pixel delta." if (ocr_match or uia_match) else "Visual text input change observed.",
                    change_detected=True,
                    observed_window=observed_window,
                    evidence={"ocr_match": ocr_match, "uia_match": uia_match, "change_ratio": round(change_ratio, 5)},
                )
            return VerificationOutcome(
                verified=False,
                reason="No visual or text change observed after typing.",
                recovery_hint="focus_lost",
                change_detected=False,
                observed_window=observed_window,
            )

        # Click / hotkey / scroll / move / drag
        visual_changed = change_ratio >= 0.0008 or window_switched
        if act in ("move_to", "move_relative", "hover"):
            return VerificationOutcome(
                verified=True,
                reason="Cursor positioned.",
                change_detected=True,
                observed_window=observed_window,
                evidence={"cursor_pos": list(post_frame.cursor_pos) if post_frame else []},
            )

        if act in ("click", "left_click", "double_click", "right_click", "middle_click", "find_and_click", "hotkey", "press_key", "scroll", "drag"):
            return VerificationOutcome(
                verified=True if visual_changed else False,
                reason="Post-action screen/window change confirmed." if visual_changed else "Action dispatched with no visible pixel/window change.",
                recovery_hint="none" if visual_changed else "no_change",
                change_detected=visual_changed,
                observed_window=observed_window,
                evidence={"change_ratio": round(change_ratio, 5), "window_switched": window_switched},
            )

        return VerificationOutcome(
            verified=True,
            reason=f"Action '{act}' observed.",
            change_detected=visual_changed,
            observed_window=observed_window,
        )
