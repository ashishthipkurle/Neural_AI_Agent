"""
Visual Grounding Engine & Pre-Click Target Validator (Phase 6 / Spec Part D §8).

Translates natural-language visual/spatial references (e.g. "Click the blue button",
"Select the third result", "Open the menu in the top-right corner", "Click the
text field below Heading") into verified physical screen targets, and validates
existence, bounds, window ownership, obstruction, and freshness before every click.
"""

from __future__ import annotations

import difflib
import logging
import math
import re
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

try:
    import win32con
    import win32gui
    import win32process

    WIN32_AVAILABLE = True
except ImportError:
    win32con = None
    win32gui = None
    win32process = None
    WIN32_AVAILABLE = False

from agent.computer_use.models import CapturedFrame, GroundedTarget
from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState

logger = logging.getLogger("computer_use.grounding")

_ORDINALS: Dict[str, int] = {
    "first": 0,
    "1st": 0,
    "second": 1,
    "2nd": 1,
    "third": 2,
    "3rd": 2,
    "fourth": 3,
    "4th": 3,
    "fifth": 4,
    "5th": 4,
    "last": -1,
}

_COLORS = ("blue", "red", "green", "orange", "yellow", "purple", "dark", "light")

_ROLE_ALIASES: Dict[str, Tuple[str, ...]] = {
    "button": ("button", "splitbutton", "button_or_chip", "icon_or_button", "input_or_button"),
    "field": ("edit", "combobox", "document", "spinner", "input_or_button"),
    "input": ("edit", "combobox", "document", "spinner", "input_or_button"),
    "textbox": ("edit", "document", "input_or_button"),
    "menu": ("menuitem", "button", "icon_or_button", "button_or_chip"),
    "tab": ("tabitem",),
    "link": ("hyperlink", "ocr_text"),
    "checkbox": ("checkbox",),
    "result": ("hyperlink", "listitem", "ocr_text", "button_or_chip"),
    "item": ("listitem", "treeitem", "menuitem", "ocr_text"),
    "icon": ("icon_or_button", "button", "custom"),
}


@dataclass
class VerificationCheck:
    ok: bool
    reason: str
    target: Optional[GroundedTarget] = None
    recalculated: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "reason": self.reason,
            "recalculated": self.recalculated,
            "target": self.target.to_dict() if self.target else None,
        }


class VisualGroundingEngine:
    """Deterministic + VLM-assisted visual target grounding & pre-click validator."""

    def __init__(self, *, min_confidence: float = 0.45, target_max_age_sec: float = 3.0) -> None:
        self.min_confidence = float(min_confidence)
        self.target_max_age_sec = float(target_max_age_sec)

    # ── Natural Query Resolution ──

    def resolve_targets(
        self,
        query: str,
        state: PerceivedScreenState,
        *,
        limit: int = 8,
    ) -> List[GroundedTarget]:
        """Rank and resolve matching GroundedTargets in the current PerceivedScreenState."""
        q_raw = (query or "").strip()
        if not q_raw or not state.targets:
            return []

        q_low = q_raw.lower()

        # Parse spatial anchor phrases: top-right, bottom-left, etc.
        corner_filter: Optional[str] = None
        for corner in ("top-right", "top right", "top-left", "top left", "bottom-right", "bottom right", "bottom-left", "bottom left"):
            if corner in q_low:
                corner_filter = corner.replace(" ", "-")
                break

        # Parse color cue: blue, red, green...
        wanted_color: Optional[str] = None
        for col in _COLORS:
            if re.search(rf"\b{col}\b", q_low):
                wanted_color = col
                break

        # Parse role constraint
        wanted_roles: Optional[Tuple[str, ...]] = None
        for role_word, mapped in _ROLE_ALIASES.items():
            if re.search(rf"\b{role_word}\b", q_low):
                wanted_roles = mapped
                break

        # Parse ordinal index ("third result", "first button")
        ordinal_idx: Optional[int] = None
        for word, idx in _ORDINALS.items():
            if re.search(rf"\b{re.escape(word)}\b", q_low):
                ordinal_idx = idx
                break

        # Parse relational filter: "<target> below/above/left of/right of <anchor>"
        rel_dir: Optional[str] = None
        anchor_target: Optional[GroundedTarget] = None
        rel_match = re.search(r"\b(below|under|above|left of|right of)\s+(.+)$", q_low)
        core_text_query = q_low
        if rel_match:
            rel_dir = rel_match.group(1)
            anchor_phrase = rel_match.group(2).strip(" .\"'")
            core_text_query = q_low[: rel_match.start()].strip()
            anchor_hits = self._match_plain_text(anchor_phrase, state.targets)
            if anchor_hits:
                anchor_target = anchor_hits[0]

        # Strip filler instructions to isolate core label text if any remains
        cleaned_label_q = re.sub(
            r"\b(click|select|open|press|tap|the|in|on|at|corner|button|text field|field|input|menu|link|tab|first|second|third|fourth|fifth|last|result|item)\b",
            " ",
            core_text_query,
        )
        if wanted_color:
            cleaned_label_q = re.sub(rf"\b{wanted_color}\b", " ", cleaned_label_q)
        if corner_filter:
            cleaned_label_q = cleaned_label_q.replace(corner_filter, " ").replace(corner_filter.replace("-", " "), " ")
        cleaned_label_q = " ".join(cleaned_label_q.split()).strip(" .\"'")

        scored: List[Tuple[GroundedTarget, float]] = []
        sw = max(1, state.width)
        sh = max(1, state.height)

        for target in state.targets:
            score = 0.0
            t_low = (target.label or "").lower().strip()
            aid_low = (target.automation_id or "").lower().strip()
            cx, cy = target.center
            rx = (cx - state.origin_x) / float(sw)
            ry = (cy - state.origin_y) / float(sh)

            # Role match
            if wanted_roles is not None:
                if target.element_type in wanted_roles:
                    score += 0.35
                elif wanted_roles == _ROLE_ALIASES["field"] and target.editable:
                    score += 0.38
                elif "button" in q_low and target.clickable:
                    score += 0.10
                else:
                    score -= 0.15

            # Visual color match (using CV metadata or label)
            if wanted_color:
                vis_col = str(target.metadata.get("visual_color") or "").lower()
                if vis_col == wanted_color or re.search(rf"\b{wanted_color}\b", t_low):
                    score += 0.45
                else:
                    score -= 0.10

            # Corner / region filtering
            if corner_filter:
                in_right = rx >= 0.72
                in_left = rx <= 0.28
                in_top = ry <= 0.22
                in_bot = ry >= 0.78
                matched_corner = (
                    (corner_filter == "top-right" and in_right and in_top)
                    or (corner_filter == "top-left" and in_left and in_top)
                    or (corner_filter == "bottom-right" and in_right and in_bot)
                    or (corner_filter == "bottom-left" and in_left and in_bot)
                )
                if matched_corner:
                    score += 0.45
                else:
                    score -= 0.35

            # Relational constraint relative to anchor element
            if rel_dir and anchor_target is not None:
                ax, ay = anchor_target.center
                dx = cx - ax
                dy = cy - ay
                if rel_dir in ("below", "under"):
                    if dy > 4 and abs(dx) < max(260, anchor_target.width * 2):
                        score += max(0.15, 0.55 - (dy / float(sh)) * 0.4)
                    else:
                        continue
                elif rel_dir == "above":
                    if dy < -4 and abs(dx) < max(260, anchor_target.width * 2):
                        score += max(0.15, 0.55 - (abs(dy) / float(sh)) * 0.4)
                    else:
                        continue
                elif rel_dir == "right of":
                    if dx > 4 and abs(dy) < max(90, anchor_target.height * 2):
                        score += max(0.15, 0.55 - (dx / float(sw)) * 0.4)
                    else:
                        continue
                elif rel_dir == "left of":
                    if dx < -4 and abs(dy) < max(90, anchor_target.height * 2):
                        score += max(0.15, 0.55 - (abs(dx) / float(sw)) * 0.4)
                    else:
                        continue

            # Text label / automation_id match
            if cleaned_label_q:
                sim_lbl = _text_match_score(cleaned_label_q, t_low)
                sim_aid = _text_match_score(cleaned_label_q, aid_low) * 0.95 if aid_low else 0.0
                best_txt = max(sim_lbl, sim_aid)
                if best_txt < 0.35 and not (wanted_color or corner_filter or rel_dir):
                    continue
                score += best_txt * 0.85

            # Native accessibility & clickability bonuses
            if target.detection_method == "uia":
                score += 0.10
            if target.clickable:
                score += 0.05
            if not target.enabled:
                score -= 0.15

            if score >= 0.32 or (ordinal_idx is not None and score >= 0.20):
                scored.append((target, score))

        if not scored:
            # Final fallback: try raw query fuzzy match across all targets
            plain = self._match_plain_text(q_low, state.targets)
            return plain[:limit]

        # If ordinal specified (e.g. "third result"), sort matching items top-to-bottom then left-to-right!
        if ordinal_idx is not None:
            top_score = max(s for _, s in scored)
            pool = [t for t, s in scored if s >= max(0.20, top_score - 0.30)]
            pool.sort(key=lambda t: (t.bounds[1] // 16, t.bounds[0]))
            if not pool:
                return []
            if ordinal_idx == -1:
                chosen = pool[-1]
            elif 0 <= ordinal_idx < len(pool):
                chosen = pool[ordinal_idx]
            else:
                return []
            return [chosen]

        scored.sort(key=lambda pair: pair[1], reverse=True)
        return [t for t, _ in scored[:limit]]

    def _match_plain_text(self, phrase: str, targets: List[GroundedTarget]) -> List[GroundedTarget]:
        q = (phrase or "").lower().strip()
        if not q:
            return []
        hits: List[Tuple[GroundedTarget, float]] = []
        for t in targets:
            s = max(
                _text_match_score(q, (t.label or "").lower()),
                _text_match_score(q, (t.automation_id or "").lower()) * 0.95 if t.automation_id else 0.0,
            )
            if s >= 0.45:
                if t.detection_method == "uia":
                    s += 0.08
                hits.append((t, s))
        hits.sort(key=lambda x: x[1], reverse=True)
        return [t for t, _ in hits]

    # ── Pre-Click Verification (Spec Part D §8 rules 1-5) ──

    def verify_target_before_click(
        self,
        target: GroundedTarget,
        *,
        query: Optional[str] = None,
        perception: Optional[HybridPerceptionEngine] = None,
        latest_frame: Optional[CapturedFrame] = None,
        allow_recalculate: bool = True,
    ) -> VerificationCheck:
        """
        Validate that target still exists, matches expected position & window,
        is unobstructed, and meets confidence/freshness before clicking.
        Recalculates dynamically via perception if stale or interface shifted.
        """
        age = time.monotonic() - float(target.timestamp_monotonic or 0.0)
        recalculated = False
        candidate = target

        # 1) Stale frame / low confidence -> recalculate fresh if perception+frame available
        if (age > self.target_max_age_sec or not candidate.valid) and allow_recalculate and query and perception and latest_frame:
            fresh_state = perception.analyze_frame(latest_frame, include_uia=True, include_ocr=True, include_cv=True)
            refreshed = self.resolve_targets(query, fresh_state, limit=1)
            if not refreshed:
                candidate.valid = False
                return VerificationCheck(ok=False, reason="Target no longer exists on refreshed screen.", target=candidate, recalculated=True)
            candidate = refreshed[0]
            recalculated = True

        if candidate.confidence < self.min_confidence:
            candidate.valid = False
            return VerificationCheck(
                ok=False,
                reason=f"Insufficient target confidence ({candidate.confidence:.2f} < {self.min_confidence:.2f}).",
                target=candidate,
                recalculated=recalculated,
            )

        if not candidate.enabled:
            return VerificationCheck(
                ok=False,
                reason=f"Target '{candidate.label}' is currently disabled.",
                target=candidate,
                recalculated=recalculated,
            )

        # 2) Window validity & bounds check (when bound to a Win32 hwnd)
        if WIN32_AVAILABLE and win32gui is not None and candidate.window_hwnd:
            hwnd = int(candidate.window_hwnd)
            if not win32gui.IsWindow(hwnd) or not win32gui.IsWindowVisible(hwnd) or win32gui.IsIconic(hwnd):
                candidate.valid = False
                return VerificationCheck(
                    ok=False,
                    reason=f"Expected target window ({hwnd}) no longer exists or is minimized.",
                    target=candidate,
                    recalculated=recalculated,
                )

            try:
                wl, wt, wr, wb = win32gui.GetWindowRect(hwnd)
            except Exception:
                wl, wt, wr, wb = (0, 0, 0, 0)

            cx, cy = candidate.center
            if wr > wl and wb > wt and not (wl <= cx <= wr and wt <= cy <= wb):
                # Interface moved/resized -> try dynamic recalculation once before failing
                if allow_recalculate and not recalculated and query and perception and latest_frame:
                    fresh_state = perception.analyze_frame(latest_frame, include_uia=True, include_ocr=True, include_cv=False)
                    refreshed = self.resolve_targets(query, fresh_state, limit=1)
                    if refreshed:
                        candidate = refreshed[0]
                        recalculated = True
                        cx, cy = candidate.center
                if not (wl <= cx <= wr and wt <= cy <= wb):
                    candidate.valid = False
                    return VerificationCheck(
                        ok=False,
                        reason=f"Target point ({cx}, {cy}) outside window bounds ({wl}, {wt}, {wr}, {wb}).",
                        target=candidate,
                        recalculated=recalculated,
                    )

            # 3) Obstruction check via physical WindowFromPoint
            unobstructed, blocker_title = self._is_point_unobstructed(cx, cy, hwnd)
            if not unobstructed:
                return VerificationCheck(
                    ok=False,
                    reason=f"Target ({cx}, {cy}) is obstructed by '{blocker_title}'.",
                    target=candidate,
                    recalculated=recalculated,
                )

        candidate.valid = True
        return VerificationCheck(ok=True, reason="Verified", target=candidate, recalculated=recalculated)

    def _is_point_unobstructed(self, x: int, y: int, expected_hwnd: int) -> Tuple[bool, str]:
        if not WIN32_AVAILABLE or win32gui is None or win32con is None:
            return True, ""
        try:
            hit_hwnd = win32gui.WindowFromPoint((int(x), int(y)))
            if not hit_hwnd:
                return True, ""
            if int(hit_hwnd) == int(expected_hwnd):
                return True, ""
            root_hit = win32gui.GetAncestor(hit_hwnd, win32con.GA_ROOT)
            root_expected = win32gui.GetAncestor(expected_hwnd, win32con.GA_ROOT) or expected_hwnd
            if int(root_hit or 0) == int(root_expected):
                return True, ""
            # Owned popups/menus belonging to the same process PID are safe (context menus / dropdowns)
            if win32process is not None:
                _, pid_hit = win32process.GetWindowThreadProcessId(hit_hwnd)
                _, pid_exp = win32process.GetWindowThreadProcessId(expected_hwnd)
                if pid_hit and pid_hit == pid_exp:
                    return True, ""
            blocker_title = win32gui.GetWindowText(root_hit or hit_hwnd) or f"hwnd:{hit_hwnd}"
            return False, blocker_title
        except Exception:
            return True, ""


def _text_match_score(query: str, label: str) -> float:
    if not query or not label:
        return 0.0
    if query == label:
        return 1.0
    if label.startswith(query):
        return 0.92
    if query in label:
        return 0.80
    q_words = set(re.findall(r"[a-z0-9]+", query))
    l_words = set(re.findall(r"[a-z0-9]+", label))
    if q_words and l_words:
        overlap = len(q_words & l_words) / float(len(q_words))
        if overlap >= 0.7:
            return 0.75 * overlap
    return difflib.SequenceMatcher(None, query, label).ratio()
