"""Accessibility Element Table builder and Freefall 3-tier TargetResolver.

Ported from Freefall `elements.py` & `live/resolve.py` and backed natively by
Indra's `PerceivedScreenState` + `VisualGroundingEngine` + Windows UIA.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from agent.computer_use.freefall_commands import NORM1000, quote
from agent.computer_use.safety_policy import _strip_marks_and_lookalikes

MAX_ELEMENTS = 150
PROMPT_VALUE_CHARS = 55

ORDINALS = {
    "first": 1, "1st": 1,
    "second": 2, "2nd": 2,
    "third": 3, "3rd": 3,
    "fourth": 4, "4th": 4,
    "fifth": 5, "5th": 5,
    "sixth": 6, "6th": 6,
    "seventh": 7, "7th": 7,
    "eighth": 8, "8th": 8,
    "ninth": 9, "9th": 9,
    "tenth": 10, "10th": 10,
    "last": -1,
}

ROLE_WORDS: Dict[str, set[str]] = {
    "field": {"edit", "textbox", "textfield", "search", "combobox"},
    "box": {"edit", "textbox", "textfield", "search", "combobox"},
    "input": {"edit", "textbox", "textfield", "search", "combobox"},
    "searchbox": {"edit", "textbox", "search"},
    "button": {"button", "menuitem", "menubutton", "splitbutton"},
    "link": {"link", "hyperlink"},
    "checkbox": {"checkbox"},
    "tab": {"tab", "tabitem", "radiobutton"},
    "menu": {"menuitem", "menu", "menubutton", "popup"},
}

STOP_WORDS = frozenset({
    "the", "a", "an", "on", "in", "of", "to", "at", "for", "please",
    "that", "this", "it", "one", "item", "element", "named", "called",
    "labeled", "with", "list", "page", "screen", "window",
})

ACTION_STOP_WORDS = frozenset({"click", "open", "press", "tap"})


def _clean_el_text(text: Any) -> str:
    s = _strip_marks_and_lookalikes(str(text or ""))
    return " ".join(s.split())[:160]


def _words(text: str) -> List[str]:
    out: List[str] = []
    for w in re.findall(r"[a-z0-9]+", text.lower()):
        out.append(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w)
    return out


@dataclass
class FreefallElementTable:
    """Numbered UI element table parallel to the live shared frame."""

    table: str
    frame_seq: int
    width: int
    height: int
    elements: Dict[int, Dict[str, Any]]
    truncated: bool = False
    t: float = field(default_factory=time.monotonic)

    def get(self, n: int) -> Optional[Dict[str, Any]]:
        return self.elements.get(int(n))

    def __len__(self) -> int:
        return len(self.elements)

    def lines(self, space: str = "pixels", limit: int = MAX_ELEMENTS) -> List[str]:
        out: List[str] = []
        for n, el in list(self.elements.items())[:limit]:
            cx = int(el["x"]) + int(el["w"]) // 2
            cy = int(el["y"]) + int(el["h"]) // 2
            if space == NORM1000:
                cx = round(cx * 1000 / max(1, self.width))
                cy = round(cy * 1000 / max(1, self.height))
            role = str(el.get("role") or "element").lower()
            name = str(el.get("title") or el.get("label") or "").strip()
            line = f"#{n} {role}"
            if name:
                line += " " + quote(name[:PROMPT_VALUE_CHARS])
            val = str(el.get("value") or "").strip()
            if val and val != name:
                line += " = " + quote(val[:PROMPT_VALUE_CHARS])
            if el.get("enabled") is False:
                line += " (disabled)"
            if el.get("layer"):
                line += f" (in open {el['layer']})"
            out.append(f"{line} @{cx},{cy}")
        return out

    @classmethod
    def from_perceived_state(cls, state: Any, *, max_items: int = MAX_ELEMENTS) -> "FreefallElementTable":
        sw = max(1, int(getattr(state, "width", 1920) or 1920))
        sh = max(1, int(getattr(state, "height", 1080) or 1080))
        ox = int(getattr(state, "origin_x", 0) or 0)
        oy = int(getattr(state, "origin_y", 0) or 0)
        targets = list(getattr(state, "targets", []) or [])
        elements: Dict[int, Dict[str, Any]] = {}
        idx = 1
        truncated = False
        for t in targets:
            bounds = getattr(t, "bounds", None)
            if not bounds or len(bounds) != 4:
                continue
            x1, y1, x2, y2 = [int(v) for v in bounds]
            lx = x1 - ox
            ly = y1 - oy
            w = max(1, x2 - x1)
            h = max(1, y2 - y1)
            cx = lx + w // 2
            cy = ly + h // 2
            if not (0 <= cx < sw and 0 <= cy < sh):
                continue
            if idx > max_items:
                truncated = True
                break
            role = str(getattr(t, "element_type", None) or getattr(t, "detection_method", "control") or "control").lower()
            label = _clean_el_text(getattr(t, "label", ""))
            src = str(getattr(t, "detection_method", "") or "").lower()
            enabled = getattr(t, "enabled", True)
            el: Dict[str, Any] = {
                "n": idx,
                "role": role,
                "title": label,
                "x": lx,
                "y": ly,
                "w": w,
                "h": h,
                "abs_x": x1,
                "abs_y": y1,
                "abs_cx": (x1 + x2) // 2,
                "abs_cy": (y1 + y2) // 2,
                "enabled": True if enabled is None else bool(enabled),
                "source": src,
            }
            if getattr(t, "in_open_layer", None):
                el["layer"] = str(t.in_open_layer)
            elements[idx] = el
            idx += 1
        return cls(
            table=f"tbl-{int(getattr(state, 'frame_id', 0) or 0)}",
            frame_seq=int(getattr(state, "frame_id", 0) or 0),
            width=sw,
            height=sh,
            elements=elements,
            truncated=truncated,
        )


def resolve_semantic_target(
    target_desc: str,
    table: Optional[FreefallElementTable],
    *,
    state: Any = None,
    grounding: Any = None,
) -> Optional[Tuple[int, int, str, str]]:
    """
    Freefall-style target lookup for `@"target"`:
    1) Search FreefallElementTable with role boosts & ordinals ('second result').
    2) Fall back to VisualGroundingEngine on PerceivedScreenState.
    Returns `(shot_x, shot_y, matched_label, via)` or None.
    """
    if table is not None and table.elements:
        toks = _words(target_desc)
        ordinal = next((ORDINALS[t] for t in toks if t in ORDINALS), None)
        roles: Optional[set[str]] = None
        for t in toks:
            if t in ROLE_WORDS:
                roles = (roles or set()) | ROLE_WORDS[t]
        content = [t for t in toks if t not in STOP_WORDS and t not in ORDINALS and t not in ROLE_WORDS]
        if len(content) > 1:
            trimmed = [t for t in content if t not in ACTION_STOP_WORDS]
            if trimmed:
                # Only drop leading verb words when another descriptive noun remains;
                # keep words like 'open' if no candidate matches without them or candidates match them directly.
                has_match_without = any(
                    any(w in set(_words(f"{el.get('title', '')} {el.get('value', '')}")) for w in trimmed)
                    for el in table.elements.values()
                )
                if has_match_without and content[0] in ACTION_STOP_WORDS and not any(
                    content[0] in set(_words(f"{el.get('title', '')} {el.get('value', '')}"))
                    for el in table.elements.values()
                ):
                    content = trimmed

        scored: List[Tuple[float, Dict[str, Any]]] = []
        for el in table.elements.values():
            el_words = set(_words(f"{el.get('title', '')} {el.get('value', '')}"))
            if not content:
                s = 0.6 if roles else 0.0
            else:
                hits = sum(
                    1 for w in content
                    if w in el_words or any(ew.startswith(w) or w.startswith(ew) for ew in el_words if len(ew) > 2)
                )
                s = hits / len(content)
            r = str(el.get("role") or "").lower()
            if roles:
                s = (s + 0.3) if any(rw in r for rw in roles) else (s * 0.55)
            if s >= 0.5:
                scored.append((min(1.0, s), el))

        if scored:
            best = max(s for s, _ in scored)
            if ordinal is None:
                _, chosen = max(scored, key=lambda sc: (sc[0], bool(sc[1].get("layer")), -sc[1]["y"]))
            else:
                cands = sorted(
                    (el for s, el in scored if s >= best - 0.15),
                    key=lambda el: (round(el["y"] / 10), el["x"]),
                )
                pos = (len(cands) - 1) if ordinal == -1 else (ordinal - 1)
                chosen = cands[pos] if 0 <= pos < len(cands) else None
            if chosen is not None:
                cx = chosen["x"] + chosen["w"] // 2
                cy = chosen["y"] + chosen["h"] // 2
                return cx, cy, str(chosen.get("title") or target_desc), "ax"

    if grounding is not None and state is not None:
        matches = grounding.resolve_targets(target_desc, state, limit=1)
        if matches:
            m = matches[0]
            ox = int(getattr(state, "origin_x", 0) or 0)
            oy = int(getattr(state, "origin_y", 0) or 0)
            mx, my = m.center
            return max(0, mx - ox), max(0, my - oy), str(m.label or target_desc), "grounding"

    return None
