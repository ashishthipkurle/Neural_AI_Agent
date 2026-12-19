"""Zero-LLM ~1ms context-sensitive instant command grammar for Indra Computer Use.

Adapted from Freefall's `instant.py` for Windows desktop interaction:
- Handles instant scroll, page scroll, and 15-second relative follow-ups
  ("again", "a little more", "another page", "scroll back").
- Handles browser-gated shortcuts (`find`, `go back`, `go forward`, `reload`,
  `new tab`, `close tab`) ONLY when a browser is frontmost.
- Handles universal tab switching, zoom, undo/redo, bare cursor clicks,
  and explicit key/chord presses (`press ctrl+s`, `press escape`).
- Never intercepts multi-step commands or SafetyPolicy-gated actions directly
  around safety checks — matched actions still dispatch through `execute_action`.
"""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

SCROLL_MEMORY_SEC = 15.0
DEFAULT_SCROLL_CLICKS = 5
PAGE_SCROLL_CLICKS = 9
HALF_PAGE_SCROLL_CLICKS = 5

_BROWSER_TOKENS = (
    "chrome",
    "msedge",
    "edge",
    "brave",
    "firefox",
    "opera",
    "vivaldi",
    "arc",
    "chromium",
    "waterfox",
)

_TAB_APP_TOKENS = _BROWSER_TOKENS + (
    "code",
    "explorer",
    "windowsterminal",
    "wt",
    "notepad++",
    "sublime",
    "pycharm",
    "idea",
)

_MULTI_CLAUSE_RE = re.compile(r"\b(?:and\s+then|then|and|after\s+that)\b", re.IGNORECASE)

_SCROLL_RE = re.compile(
    r"^(?:please\s+)?scroll\s+(up|down|left|right)(?:\s+(?:by\s+)?(\d+|half\s+(?:a\s+)?page|(?:one|1)\s+page|a\s+little|slightly|more))?[!.]*$",
    re.IGNORECASE,
)
_PAGE_SCROLL_RE = re.compile(
    r"^(?:please\s+)?(?:page\s+(up|down)|(up|down)\s+(?:half|1|one)\s+page)[!.]*$",
    re.IGNORECASE,
)
_REPEAT_AGAIN_RE = re.compile(
    r"^(?:scroll\s+)?(?:again|keep\s+scrolling|one\s+more\s+time|more)[!.]*$",
    re.IGNORECASE,
)
_REPEAT_LITTLE_RE = re.compile(
    r"^(?:scroll\s+)?(?:a\s+little\s+more|a\s+bit\s+more|slightly\s+more|just\s+a\s+bit)[!.]*$",
    re.IGNORECASE,
)
_REPEAT_PAGE_RE = re.compile(
    r"^(?:scroll\s+)?(?:another\s+page|one\s+more\s+page|next\s+page\s+down)[!.]*$",
    re.IGNORECASE,
)
_REPEAT_REVERSE_RE = re.compile(
    r"^(?:scroll\s+back(?:\s+up|\s+down)?|go\s+the\s+other\s+way)[!.]*$",
    re.IGNORECASE,
)
_ZOOM_RE = re.compile(
    r"^(?:please\s+)?zoom\s+(in|out|reset)(?:\s+(?:a\s+little|slightly))?[!.]*$",
    re.IGNORECASE,
)
_TAB_SWITCH_RE = re.compile(
    r"^(?:please\s+)?(?:switch\s+to\s+(?:the\s+)?)?(next|previous|prev|last)\s+tab[!.]*$",
    re.IGNORECASE,
)
_BROWSER_ACTION_RE = re.compile(
    r"^(?:please\s+)?(?:(open\s+)?(?:the\s+)?(?:find(?:\s+bar)?|search\s+(?:this\s+|on\s+)?page)|"
    r"(go\s+)?(back|forward)(?:\s+a\s+page)?|"
    r"(reload|refresh)(?:\s+(?:the\s+)?page)?|"
    r"(open\s+(?:a\s+)?)?new\s+tab|"
    r"close\s+(?:this\s+)?tab)[!.]*$",
    re.IGNORECASE,
)
_UNDO_REDO_RE = re.compile(r"^(?:please\s+)?(undo|redo)(?:\s+(?:that|last\s+action))?[!.]*$", re.IGNORECASE)
_BARE_CLICK_RE = re.compile(
    r"^(?:please\s+)?(left\s+click|double\s+click|right\s+click|click)(?:\s+(?:here|there|now))?[!.]*$",
    re.IGNORECASE,
)
_PRESS_CHORD_RE = re.compile(r"^(?:please\s+)?(?:press|hit)\s+([a-z0-9_+ \-]{1,40})[!.]*$", re.IGNORECASE)

_KEY_ALIASES: Dict[str, str] = {
    "control": "ctrl",
    "command": "ctrl",
    "win": "win",
    "windows": "win",
    "return": "enter",
    "esc": "escape",
    "spacebar": "space",
    "del": "delete",
    "pgup": "pageup",
    "pgdn": "pagedown",
    "plus": "equal",
    "equals": "equal",
    "minus": "minus",
}


def is_browser(process_name: str = "", window_title: str = "") -> bool:
    """Return True if the focused application is a web browser."""
    proc = (process_name or "").lower()
    win = (window_title or "").lower()
    return any(tok in proc for tok in _BROWSER_TOKENS) or any(
        b in win for b in ("google chrome", "microsoft edge", "brave", "mozilla firefox")
    )


def _supports_tabs(process_name: str = "", window_title: str = "") -> bool:
    proc = (process_name or "").lower()
    return is_browser(process_name, window_title) or any(tok in proc for tok in _TAB_APP_TOKENS)


def _reverse_direction(direction: str) -> str:
    return {"down": "up", "up": "down", "left": "right", "right": "left"}.get(direction, "up")


def _parse_key_chord(raw: str) -> List[str]:
    parts = [p.strip().lower() for p in re.split(r"[\s+\-]+", raw or "") if p.strip()]
    normalized = [_KEY_ALIASES.get(p, p) for p in parts]
    return [p for p in normalized if p]


@dataclass
class InstantMatch:
    name: str
    action_type: str
    params: Dict[str, Any] = field(default_factory=dict)
    description: str = ""
    expected_outcome: str = ""


class InstantCommandEngine:
    """Stateful <1ms grammar matcher with context gating and 15s scroll memory."""

    def __init__(self, *, scroll_memory_sec: float = SCROLL_MEMORY_SEC) -> None:
        self._lock = threading.RLock()
        self._scroll_memory_sec = float(scroll_memory_sec)
        self._last_scroll_dir: Optional[str] = None
        self._last_scroll_clicks: int = DEFAULT_SCROLL_CLICKS
        self._last_scroll_at: float = 0.0

    def reset(self) -> None:
        with self._lock:
            self._last_scroll_dir = None
            self._last_scroll_clicks = DEFAULT_SCROLL_CLICKS
            self._last_scroll_at = 0.0

    def _record_scroll(self, direction: str, clicks: int, now: float) -> None:
        with self._lock:
            self._last_scroll_dir = direction
            self._last_scroll_clicks = max(1, int(clicks))
            self._last_scroll_at = now

    def match(
        self,
        text: str,
        *,
        process_name: str = "",
        window_title: str = "",
        cursor_pos: Tuple[int, int] = (0, 0),
        now: Optional[float] = None,
    ) -> Optional[InstantMatch]:
        """Match an instant UI adjustment command or return None for normal planning."""
        clean = " ".join((text or "").strip().split())
        if not clean or len(clean) > 90:
            return None
        if _MULTI_CLAUSE_RE.search(clean):
            return None
        ts = time.monotonic() if now is None else float(now)

        # 1) Explicit scroll commands
        m_scroll = _SCROLL_RE.match(clean)
        if m_scroll:
            direction = m_scroll.group(1).lower()
            mod = (m_scroll.group(2) or "").strip().lower()
            clicks = DEFAULT_SCROLL_CLICKS
            if mod.isdigit():
                clicks = max(1, min(30, int(mod)))
            elif "half" in mod:
                clicks = HALF_PAGE_SCROLL_CLICKS
            elif "page" in mod:
                clicks = PAGE_SCROLL_CLICKS
            elif "little" in mod or "slightly" in mod:
                clicks = 2
            elif "more" in mod:
                clicks = 7
            self._record_scroll(direction, clicks, ts)
            return InstantMatch(
                name=f"scroll_{direction}",
                action_type="scroll",
                params={"direction": direction, "clicks": clicks},
                description=f"Scrolled {direction} ({clicks})",
                expected_outcome=f"Viewport scrolled {direction}",
            )

        m_page = _PAGE_SCROLL_RE.match(clean)
        if m_page:
            direction = (m_page.group(1) or m_page.group(2) or "down").lower()
            clicks = HALF_PAGE_SCROLL_CLICKS if "half" in clean.lower() else PAGE_SCROLL_CLICKS
            self._record_scroll(direction, clicks, ts)
            return InstantMatch(
                name=f"page_scroll_{direction}",
                action_type="scroll",
                params={"direction": direction, "clicks": clicks},
                description=f"Page scroll {direction}",
                expected_outcome=f"Viewport scrolled {direction}",
            )

        # 2) Relative scroll follow-ups within 15s window
        with self._lock:
            last_dir = self._last_scroll_dir
            last_clicks = self._last_scroll_clicks
            last_at = self._last_scroll_at

        if last_dir and (ts - last_at) <= self._scroll_memory_sec:
            if _REPEAT_AGAIN_RE.match(clean):
                self._record_scroll(last_dir, last_clicks, ts)
                return InstantMatch(
                    name="scroll_again",
                    action_type="scroll",
                    params={"direction": last_dir, "clicks": last_clicks},
                    description=f"Scrolled {last_dir} again ({last_clicks})",
                    expected_outcome=f"Continued scrolling {last_dir}",
                )
            if _REPEAT_LITTLE_RE.match(clean):
                small = max(2, round(last_clicks * 0.5))
                self._record_scroll(last_dir, small, ts)
                return InstantMatch(
                    name="scroll_little_more",
                    action_type="scroll",
                    params={"direction": last_dir, "clicks": small},
                    description=f"Scrolled {last_dir} a little more ({small})",
                    expected_outcome=f"Scrolled {last_dir} slightly further",
                )
            if _REPEAT_PAGE_RE.match(clean):
                self._record_scroll(last_dir, PAGE_SCROLL_CLICKS, ts)
                return InstantMatch(
                    name="scroll_another_page",
                    action_type="scroll",
                    params={"direction": last_dir, "clicks": PAGE_SCROLL_CLICKS},
                    description=f"Scrolled {last_dir} another page",
                    expected_outcome=f"Scrolled {last_dir} by one page",
                )
            if _REPEAT_REVERSE_RE.match(clean):
                rev = _reverse_direction(last_dir)
                self._record_scroll(rev, last_clicks, ts)
                return InstantMatch(
                    name="scroll_reverse",
                    action_type="scroll",
                    params={"direction": rev, "clicks": last_clicks},
                    description=f"Scrolled back {rev}",
                    expected_outcome=f"Scrolled {rev}",
                )

        # 3) Tab switching (browsers & tabbed editors)
        m_tab = _TAB_SWITCH_RE.match(clean)
        if m_tab and _supports_tabs(process_name, window_title):
            which = m_tab.group(1).lower()
            if which == "next":
                keys = ["ctrl", "tab"]
                desc = "Switched to next tab"
            else:
                keys = ["ctrl", "shift", "tab"]
                desc = "Switched to previous tab"
            return InstantMatch(
                name="switch_tab",
                action_type="hotkey",
                params={"keys": keys},
                description=desc,
                expected_outcome="Active tab changed",
            )

        # 4) Zoom controls
        m_zoom = _ZOOM_RE.match(clean)
        if m_zoom:
            kind = m_zoom.group(1).lower()
            key_map = {"in": ["ctrl", "equal"], "out": ["ctrl", "minus"], "reset": ["ctrl", "0"]}
            return InstantMatch(
                name=f"zoom_{kind}",
                action_type="hotkey",
                params={"keys": key_map[kind]},
                description=f"Zoom {kind}",
                expected_outcome=f"Zoom level adjusted ({kind})",
            )

        # 5) Browser-gated commands (`find`, `back`, `forward`, `reload`, `new tab`, `close tab`)
        if _BROWSER_ACTION_RE.match(clean):
            if not is_browser(process_name, window_title):
                return None
            low = clean.lower()
            if "find" in low or "search" in low:
                return InstantMatch(
                    name="browser_find",
                    action_type="hotkey",
                    params={"keys": ["ctrl", "f"]},
                    description="Opened browser find bar",
                    expected_outcome="Find bar open",
                )
            if "back" in low:
                return InstantMatch(
                    name="browser_back",
                    action_type="hotkey",
                    params={"keys": ["alt", "left"]},
                    description="Navigated back",
                    expected_outcome="Browser navigated back",
                )
            if "forward" in low:
                return InstantMatch(
                    name="browser_forward",
                    action_type="hotkey",
                    params={"keys": ["alt", "right"]},
                    description="Navigated forward",
                    expected_outcome="Browser navigated forward",
                )
            if "reload" in low or "refresh" in low:
                return InstantMatch(
                    name="browser_reload",
                    action_type="hotkey",
                    params={"keys": ["ctrl", "r"]},
                    description="Reloaded page",
                    expected_outcome="Page reloaded",
                )
            if "new tab" in low:
                return InstantMatch(
                    name="browser_new_tab",
                    action_type="hotkey",
                    params={"keys": ["ctrl", "t"]},
                    description="Opened new tab",
                    expected_outcome="New browser tab opened",
                )
            if "close" in low:
                return InstantMatch(
                    name="browser_close_tab",
                    action_type="hotkey",
                    params={"keys": ["ctrl", "w"]},
                    description="Closed current tab",
                    expected_outcome="Browser tab closed",
                )

        # 6) Undo / Redo
        m_undo = _UNDO_REDO_RE.match(clean)
        if m_undo:
            verb = m_undo.group(1).lower()
            keys = ["ctrl", "z"] if verb == "undo" else ["ctrl", "y"]
            return InstantMatch(
                name=verb,
                action_type="hotkey",
                params={"keys": keys},
                description=f"Executed {verb}",
                expected_outcome=f"{verb.title()} applied",
            )

        # 7) Bare clicks at current pointer
        m_click = _BARE_CLICK_RE.match(clean)
        if m_click:
            phrase = m_click.group(1).lower()
            button = "right" if "right" in phrase else "left"
            clicks = 2 if "double" in phrase else 1
            cx, cy = int(cursor_pos[0]), int(cursor_pos[1])
            return InstantMatch(
                name="bare_click",
                action_type="click",
                params={"x": cx, "y": cy, "button": button, "clicks": clicks},
                description=f"{phrase.title()} at ({cx}, {cy})",
                expected_outcome="Pointer clicked",
            )

        # 8) Explicit key / chord press ("press escape", "press ctrl s", "press alt+tab")
        m_press = _PRESS_CHORD_RE.match(clean)
        if m_press:
            keys = _parse_key_chord(m_press.group(1))
            if 1 <= len(keys) <= 4:
                if len(keys) == 1:
                    return InstantMatch(
                        name="press_key",
                        action_type="press_key",
                        params={"key": keys[0]},
                        description=f"Pressed {keys[0]}",
                        expected_outcome=f"Key {keys[0]} pressed",
                    )
                return InstantMatch(
                    name="press_hotkey",
                    action_type="hotkey",
                    params={"keys": keys},
                    description=f"Pressed {'+'.join(keys)}",
                    expected_outcome=f"Hotkey {'+'.join(keys)} pressed",
                )

        return None
