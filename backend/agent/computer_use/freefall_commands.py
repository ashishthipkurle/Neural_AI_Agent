"""Full Freefall line-command grammar, streaming LineParser, and coordinate mapping.

Ported cleanly from `walidboulanouar/freefall` (`commands.py`, `draw.py`, `act/keys.py`,
`act/mapping.py`) and adapted for Indra's Windows Desktop & Screen Share runtime:
- Supports `move`, `click`, `double`, `drag`, `scroll`, `type`, `press`, `hold`,
  `release`, `wait`, `inspect`, `copy`, `open`, `snap`, `say`, `note`, `task`,
  `point`, `done`.
- Supports element-table tokens (`#N`) and semantic live target refs (`@"target"`).
- Supports all overlay draw verbs (`box`, `highlight`, `circle`, `ellipse`,
  `line`, `arrow`, `stroke`, `step`, `label`, `card`, `text`, `pen`, `marker`,
  `erase`, `clear`, `answer`) with secret-asking guard and link stripping.
- Converts `norm1000` (0..1000 grid) <-> frame pixels <-> Windows virtual desktop pixels.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple, Union

from agent.computer_use.freefall_open_links import link_error

PIXELS = "pixels"
NORM1000 = "norm1000"
COORDINATE_SPACES = (PIXELS, NORM1000)
GRID = 1000

MAX_WAIT_MS = 10_000
MIN_COPY_PX = 8
MAX_TYPE_CHARS = 2_000
MAX_POINT_CHARS = 200
MAX_OPEN_CHARS = 200
MAX_LABEL_CHARS = 120
MAX_ELEMENT_ID = 100_000
MAX_STROKES_PER_TURN = 6
MAX_STROKE_POINTS = 48

COLORS = frozenset({
    "red", "orange", "yellow", "green", "mint", "teal", "cyan",
    "blue", "indigo", "purple", "pink", "brown", "gray", "white", "black",
})

SHAPES = (
    "box", "highlight", "circle", "ellipse", "line", "arrow",
    "stroke", "step", "label", "card", "text", "pen", "marker",
    "erase", "answer",
)
DRAW_VERBS = frozenset(SHAPES) | {"clear"}
DRAW_ALIASES = {
    "rect": "box",
    "rectangle": "box",
    "oval": "ellipse",
    "polyline": "stroke",
    "highlighter": "marker",
    "badge": "step",
    "eraser": "erase",
    "callout": "card",
}
ELEMENT_SHAPES = frozenset({"box", "highlight", "circle", "ellipse", "arrow", "step", "label", "card", "answer"})
ELEMENT_DRAW_VERBS = frozenset(f"el_{s}" for s in ELEMENT_SHAPES)
ALL_DRAW_VERBS = DRAW_VERBS | ELEMENT_DRAW_VERBS

ELEMENT_VERBS = frozenset({"el_press", "el_type", "el_focus"})
VERBS = frozenset({
    "move", "click", "double", "drag", "scroll", "type", "press",
    "hold", "release", "wait", "inspect", "say", "done", "task",
    "note", "point", "focus", "open", "snap", "ink", "copy",
}) | DRAW_VERBS

VERB_ALIASES = {
    "doubleclick": "double",
    "double_click": "double",
    "dblclick": "double",
    "rightclick": "click",
    "right_click": "click",
    "mouse_move": "move",
    "hover": "move",
    "key": "press",
    "hotkey": "press",
    "keypress": "press",
    "sleep": "wait",
    "finish": "done",
    "write": "type",
    "tile": "snap",
    **DRAW_ALIASES,
}

MUTATING = frozenset({"click", "double", "drag", "type", "press", "hold", "scroll", "open", "snap", "copy"}) | ELEMENT_VERBS
POINTER = frozenset({"move", "click", "double", "drag", "scroll", "inspect"})
RECT_VERBS = frozenset({"inspect", "highlight", "box", "ellipse", "copy", "erase"})
SHOW_VERBS = frozenset({"point_at", "el_point"}) | ALL_DRAW_VERBS
ELEMENT_REF_VERBS = ELEMENT_VERBS | {"el_point"} | ELEMENT_DRAW_VERBS
COORD_VERBS = POINTER | {"point_at", "box", "highlight", "ellipse", "circle", "line", "arrow", "step", "label", "card", "text", "answer", "pen", "marker", "erase", "copy"}
GUIDE_VERBS = frozenset({"say", "done", "note", "task", "wait", "inspect"}) | SHOW_VERBS
STRING_VERBS = frozenset({"type", "say", "done", "note", "point", "open", "answer"})

MODIFIERS = frozenset({"ctrl", "alt", "shift", "win"})
_KEY_MAP = {
    "control": "ctrl",
    "leftcontrol": "ctrl",
    "rightcontrol": "ctrl",
    "cmd": "win",
    "command": "win",
    "super": "win",
    "meta": "win",
    "windows": "win",
    "option": "alt",
    "alt": "alt",
    "menu": "alt",
    "return": "enter",
    "enter": "enter",
    "esc": "escape",
    "escape": "escape",
    "bs": "backspace",
    "back": "backspace",
    "del": "delete",
    "forwarddelete": "delete",
    "spacebar": "space",
    "pgup": "pageup",
    "pgdn": "pagedown",
    "plus": "equal",
    "equals": "equal",
}

_PREFIX = re.compile(r"^\s*(?:[-*•>]+\s*|\d+[.)]\s+|`+)?")
_NUM = r"-?\d+(?:\.\d+)?"
_ELEMENT = re.compile(r"#(\d{1,6})\b(.*)$", re.S)
_SEMANTIC_REF = re.compile(r'@(?:"([^"]+)"|\'([^\']+)\'|(t\d+)\b)')
_SMART = str.maketrans({"“": '"', "”": '"', "„": '"', "‘": "'", "’": "'"})
_HEX = re.compile(r"^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")
_ID_OPT = re.compile(r"^(?:@|id=)([A-Za-z0-9_-]{1,24})$")
_ASKS_SECRET = re.compile(
    r"\b(?:enter|type|give|send|share|tell|provide|paste|input|write|re-?enter|confirm|submit|say|read\s+out|"
    r"what(?:'s| is))\b[^.\n]{0,30}?\b(?:password|passcode|passphrase|pin|"
    r"(?:verification|security|one[- ]time|2fa|login|sms|authentication)\s+code)s?\b",
    re.IGNORECASE,
)
_MD_LINK = re.compile(r"\[([^\]\n]*)\]\(([^)\n]*)\)")
_AUTOLINK = re.compile(r"<([a-zA-Z][a-zA-Z0-9+.-]*:[^>\s]*)>")

_SNAP_POSITIONS = frozenset({"left", "right", "top", "bottom", "top_left", "top_right", "bottom_left", "bottom_right", "center"})


def normalize_key(name: str) -> Optional[str]:
    clean = str(name or "").strip().lower()
    if not clean:
        return None
    if clean in _KEY_MAP:
        return _KEY_MAP[clean]
    if clean in MODIFIERS:
        return clean
    if re.fullmatch(r"[a-z0-9]", clean) or re.fullmatch(r"f(?:[1-9]|1[0-9]|2[0-4])", clean):
        return clean
    if clean in {
        "tab", "space", "backspace", "delete", "home", "end", "pageup", "pagedown",
        "left", "right", "up", "down", "capslock", "insert", "printscreen",
        "volumeup", "volumedown", "mute", "=", "+", "-", "[", "]", ";", "'", "\\", ",", "/", ".", "`",
    }:
        return clean
    return None


def parse_combo(raw: str) -> Optional[List[str]]:
    parts = [p.strip() for p in re.split(r"[+\-]", str(raw or "")) if p.strip()]
    if not parts:
        return None
    out: List[str] = []
    for p in parts:
        k = normalize_key(p)
        if k is None:
            return None
        out.append(k)
    return out


def quote(text: str) -> str:
    s = str(text or "").replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\t", "\\t")
    return f'"{s}"'


def asks_for_secret(text: str) -> bool:
    return bool(_ASKS_SECRET.search(text or ""))


def strip_links(text: str) -> str:
    return _AUTOLINK.sub(r"\1", _MD_LINK.sub(r"\1", text or ""))


def _unquote(text: str) -> str:
    s = text.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "\"'":
        s = s[1:-1]
        out: List[str] = []
        i = 0
        while i < len(s):
            ch = s[i]
            if ch == "\\" and i + 1 < len(s):
                nxt = s[i + 1]
                out.append({"n": "\n", "t": "\t", '"': '"', "'": "'", "\\": "\\"}.get(nxt, "\\" + nxt))
                i += 2
                continue
            out.append(ch)
            i += 1
        return "".join(out)
    return s


def _unterminated_quote(text: str) -> bool:
    s = text.strip()
    if not s or s[0] not in "\"'":
        return False
    i = 1
    while i < len(s):
        if s[i] == "\\":
            i += 2
            continue
        if s[i] == s[0]:
            return False
        i += 1
    return True


def _clean(line: str) -> str:
    s = line.translate(_SMART).strip()
    s = _PREFIX.sub("", s, count=1).rstrip("`").strip()
    s = re.sub(r"^([A-Za-z_]+)\((.*)\)\s*;?$", r"\1 \2", s)
    return s


def _nums(tokens: List[str], n: int) -> Optional[List[int]]:
    if len(tokens) < n:
        return None
    out: List[int] = []
    for t in tokens[:n]:
        if not re.fullmatch(_NUM, t):
            return None
        val = float(t)
        if not -(2**31) <= val <= 2**31 - 1:
            return None
        out.append(round(val))
    return out


def _label(tail: str) -> Optional[str]:
    t = tail.strip()
    if t.startswith(":"):
        t = t[1:].strip()
    if not t:
        return ""
    if not (len(t) >= 2 and t[0] in "\"'" and t[-1] == t[0]):
        return None
    txt = " ".join(_unquote(t).split())
    if len(txt) > MAX_LABEL_CHARS or not txt.isprintable():
        return None
    return txt


@dataclass
class FreefallCommand:
    verb: str
    args: Dict[str, Any]
    raw: str
    index: int = 0
    source: Optional[str] = None

    @property
    def as_written(self) -> str:
        return self.source or self.raw


@dataclass
class FreefallRejected:
    raw: str
    reason: str
    index: int = 0


FreefallParsed = Union[FreefallCommand, FreefallRejected]


@dataclass(frozen=True)
class FrameMapping:
    """Screenshot pixels <-> virtual desktop screen coordinates."""

    shot_w: int
    shot_h: int
    origin_x: float
    origin_y: float
    width_px: float
    height_px: float

    @classmethod
    def for_frame(cls, frame: Any) -> "FrameMapping":
        sw = max(1, int(getattr(frame, "width", 1920) or 1920))
        sh = max(1, int(getattr(frame, "height", 1080) or 1080))
        ox = float(getattr(frame, "origin_x", 0) or 0)
        oy = float(getattr(frame, "origin_y", 0) or 0)
        return cls(sw, sh, ox, oy, float(sw), float(sh))

    def to_global(self, x: float, y: float) -> Tuple[int, int]:
        x = min(max(x, 0.0), float(self.shot_w - 1))
        y = min(max(y, 0.0), float(self.shot_h - 1))
        gx = self.origin_x + (x + 0.5) * self.width_px / self.shot_w
        gy = self.origin_y + (y + 0.5) * self.height_px / self.shot_h
        return int(round(gx)), int(round(gy))


def model_space(model: str) -> str:
    """Return 'norm1000' for Gemini/Qwen3-VL/Holo3 models or 'pixels' otherwise."""
    m = (model or "").lower()
    name = m.rsplit("/", 1)[-1]
    if re.match(r"(?:qwen3-vl|qwen3\.5|holo-?3(?:\.\d+)?)(?:$|[:-])", name):
        return NORM1000
    return NORM1000 if "gemini" in m else PIXELS


def grid_to_px(value: int, size: int) -> int:
    v = max(0, min(GRID - 1, value))
    return max(0, min(size - 1, int(v / GRID * size)))


def grid_len_to_px(value: int, size: int) -> int:
    return max(1, round(max(0, min(GRID, value)) / GRID * size))


def _parse_draw_options(tokens: List[str]) -> Dict[str, Any]:
    opts: Dict[str, Any] = {}
    for tok in tokens:
        tl = tok.lower()
        if tl == "keep":
            opts["keep"] = True
        elif tl == "straight":
            opts["straight"] = True
        elif _ID_OPT.match(tok):
            opts["id"] = _ID_OPT.match(tok).group(1)
        elif tl.startswith("color="):
            c = tl.split("=", 1)[1]
            if c in COLORS or _HEX.match(c):
                opts["color"] = c
        elif tl in COLORS or _HEX.match(tok):
            opts["color"] = tl if tl in COLORS else tok
        elif tl.startswith("width="):
            try:
                opts["width"] = max(1, min(24, int(tl.split("=", 1)[1])))
            except ValueError:
                pass
    return opts


def _parse_draw_line(
    verb: str,
    verb_word: str,
    rest: str,
    raw: str,
    index: int,
    in_bounds,
    elements,
) -> FreefallParsed:
    def bad(reason: str) -> FreefallRejected:
        return FreefallRejected(raw=raw, reason=reason, index=index)

    if verb == "clear":
        return FreefallCommand("clear", {}, raw, index)

    if verb == "erase":
        if rest.startswith("@"):
            return FreefallCommand("erase", {"id": rest.split()[0].lstrip("@")}, raw, index)
        toks = [t for t in re.split(r"[\s,]+", rest) if t]
        v = _nums(toks, 4)
        if v:
            return FreefallCommand("erase", {"x": v[0], "y": v[1], "w": v[2], "h": v[3]}, raw, index)
        return bad("erase needs @id or X Y W H")

    if verb == "answer":
        if rest.startswith("#"):
            m = _ELEMENT.match(rest)
            if m and elements is not None and elements.get(int(m.group(1))):
                n = int(m.group(1))
                text = _unquote(m.group(2).strip())
                if asks_for_secret(text):
                    return bad("answer cannot ask for passwords or OTP codes")
                return FreefallCommand("el_answer", {"el": n, "element": elements.get(n), "text": strip_links(text)}, raw, index)
        if _unterminated_quote(rest):
            return bad("unterminated quoted string in answer")
        # answer X Y "text" OR answer "text"
        m_xy = re.match(rf"^({_NUM})[\s,]+({_NUM})\s+(.+)$", rest, re.S)
        if m_xy:
            xy = _nums([m_xy.group(1), m_xy.group(2)], 2)
            text = _unquote(m_xy.group(3).strip())
            if xy and text:
                if asks_for_secret(text):
                    return bad("answer cannot ask for passwords or OTP codes")
                return FreefallCommand("answer", {"x": xy[0], "y": xy[1], "text": strip_links(text)}, raw, index)
        text = _unquote(rest)
        if not text:
            return bad('answer needs quoted text: answer "response"')
        if asks_for_secret(text):
            return bad("answer cannot ask for passwords or OTP codes")
        return FreefallCommand("answer", {"text": strip_links(text)}, raw, index)

    # Check element `#N` target on draw shapes (`box #3 "Save"`, `circle #2`, `arrow #4 "Here"`, `step 1 #5 "Next"`)
    if verb == "step":
        m_step = re.match(r"^(\d+)\s+(.+)$", rest, re.S)
        if not m_step:
            return bad('step needs K X Y ["label"] or K #N ["label"]')
        k_num = max(1, min(99, int(m_step.group(1))))
        tail = m_step.group(2).strip()
        if tail.startswith("#") and elements is not None:
            em = _ELEMENT.match(tail)
            if em and elements.get(int(em.group(1))):
                n = int(em.group(1))
                lbl = _label(em.group(2)) or ""
                return FreefallCommand("el_step", {"el": n, "element": elements.get(n), "step": k_num, "label": lbl}, raw, index)
        if tail.startswith("@"):
            sm = _SEMANTIC_REF.match(tail)
            if sm:
                target_desc = sm.group(1) or sm.group(2) or sm.group(3)
                lbl = _unquote(tail[sm.end():].strip())
                return FreefallCommand("step", {"target_ref": target_desc, "step": k_num, "label": lbl}, raw, index)
        m_xy = re.match(rf"^({_NUM})[\s,]+({_NUM})(.*)$", tail, re.S)
        if not m_xy:
            return bad("step needs K X Y")
        xy = _nums([m_xy.group(1), m_xy.group(2)], 2)
        if xy is None or not in_bounds(*xy):
            return bad("step outside screenshot")
        rem = m_xy.group(3).strip()
        lbl_m = re.match(r'^("(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\')(.*)$', rem, re.S)
        lbl = _unquote(lbl_m.group(1)) if lbl_m else ""
        opts = _parse_draw_options((lbl_m.group(2) if lbl_m else rem).split())
        return FreefallCommand("step", {"step": k_num, "x": xy[0], "y": xy[1], "label": lbl, **opts}, raw, index)

    if verb in ELEMENT_SHAPES and rest.startswith("#"):
        em = _ELEMENT.match(rest)
        if em:
            n = int(em.group(1))
            if elements is None or not elements.get(n):
                return bad(f"no element #{n} in the table")
            rem = em.group(2).strip()
            lbl_m = re.match(r'^("(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\')(.*)$', rem, re.S)
            lbl = _unquote(lbl_m.group(1)) if lbl_m else ""
            opts = _parse_draw_options((lbl_m.group(2) if lbl_m else rem).split())
            return FreefallCommand(f"el_{verb}", {"el": n, "element": elements.get(n), "label": lbl, **opts}, raw, index)

    if verb == "stroke":
        toks = [t for t in re.split(r"[\s,]+", rest) if t]
        nums: List[int] = []
        opt_start = len(toks)
        for idx, tok in enumerate(toks):
            if re.fullmatch(_NUM, tok):
                nums.append(round(float(tok)))
            else:
                opt_start = idx
                break
        if len(nums) < 4 or len(nums) % 2 != 0:
            return bad("stroke needs X1 Y1 X2 Y2 ...")
        pts = [(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)][:MAX_STROKE_POINTS]
        opts = _parse_draw_options(toks[opt_start:])
        return FreefallCommand("stroke", {"points": pts, **opts}, raw, index)

    # Coordinate shapes: box/highlight/ellipse (4 nums), line/arrow (4 nums), circle (3 nums or @ref), label/card/text (2 nums + str)
    # Extract trailing quoted label/text + options cleanly
    quote_split = re.match(r'^(.*?)\s+("(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\')(.*)$', rest, re.S)
    geom_part = quote_split.group(1).strip() if quote_split else rest
    txt_val = _unquote(quote_split.group(2)) if quote_split else ""
    opts = _parse_draw_options((quote_split.group(3) if quote_split else "").split())
    if asks_for_secret(txt_val):
        return bad("overlay drawing cannot ask for credentials")

    toks = [t for t in re.split(r"[\s,]+", geom_part) if t]
    if verb in ("box", "highlight", "ellipse"):
        v = _nums(toks, 4)
        if not v or v[2] <= 0 or v[3] <= 0:
            return bad(f"{verb} needs X Y W H")
        if not opts and len(toks) > 4:
            opts = _parse_draw_options(toks[4:])
        return FreefallCommand(verb, {"x": v[0], "y": v[1], "w": v[2], "h": v[3], "label": txt_val, **opts}, raw, index)
    if verb == "circle":
        if geom_part.startswith("@"):
            sm = _SEMANTIC_REF.match(geom_part)
            if sm:
                target_desc = sm.group(1) or sm.group(2) or sm.group(3)
                rem_toks = geom_part[sm.end():].split()
                rad = int(rem_toks[0]) if rem_toks and rem_toks[0].isdigit() else 28
                return FreefallCommand("circle", {"target_ref": target_desc, "r": rad, "label": txt_val, **opts}, raw, index)
        v = _nums(toks, 3)
        if not v or v[2] <= 0:
            return bad("circle needs X Y R")
        return FreefallCommand("circle", {"x": v[0], "y": v[1], "r": v[2], "label": txt_val, **opts}, raw, index)
    if verb in ("line", "arrow"):
        if "@" in geom_part:
            m_arr_ref = re.match(rf"^({_NUM})[\s,]+({_NUM})\s+(.+)$", geom_part)
            if m_arr_ref:
                xy = _nums([m_arr_ref.group(1), m_arr_ref.group(2)], 2)
                sm = _SEMANTIC_REF.match(m_arr_ref.group(3).strip())
                if xy and sm:
                    return FreefallCommand(
                        verb,
                        {"x1": xy[0], "y1": xy[1], "target_ref": sm.group(1) or sm.group(2) or sm.group(3), "label": txt_val, **opts},
                        raw,
                        index,
                    )
        v = _nums(toks, 4)
        if not v:
            return bad(f"{verb} needs X1 Y1 X2 Y2")
        return FreefallCommand(verb, {"x1": v[0], "y1": v[1], "x2": v[2], "y2": v[3], "label": txt_val, **opts}, raw, index)
    if verb in ("label", "card", "text"):
        v = _nums(toks, 2)
        if not v or not txt_val:
            return bad(f'{verb} needs X Y "text"')
        return FreefallCommand(verb, {"x": v[0], "y": v[1], "text": strip_links(txt_val), **opts}, raw, index)
    if verb in ("pen", "marker"):
        nums = [round(float(t)) for t in toks if re.fullmatch(_NUM, t)]
        if len(nums) < 4:
            return bad(f"{verb} needs X Y DX DY ...")
        pts = [(nums[0], nums[1])]
        cx, cy = nums[0], nums[1]
        for i in range(2, len(nums) - 1, 2):
            cx += nums[i]
            cy += nums[i + 1]
            pts.append((cx, cy))
        return FreefallCommand(verb, {"points": pts[:MAX_STROKE_POINTS], **opts}, raw, index)
    return bad(f"unsupported draw verb {verb!r}")


def parse_line(
    line: str,
    *,
    width: Optional[int] = None,
    height: Optional[int] = None,
    index: int = 0,
    elements: Any = None,
) -> Optional[FreefallParsed]:
    """Parse one Freefall command line cleanly, returning None for prose/blanks."""
    s = _clean(line)
    if not s or s.startswith("#") or s.startswith("//"):
        return None
    m = re.match(r"([A-Za-z_]+)\b(.*)$", s)
    if not m:
        return None
    verb_word = m.group(1)
    verb_raw = verb_word.lower()
    verb = VERB_ALIASES.get(verb_raw, verb_raw)
    if verb not in VERBS:
        return None
    rest = m.group(2).strip()
    raw = s

    def bad(reason: str) -> FreefallRejected:
        return FreefallRejected(raw=raw, reason=reason, index=index)

    def in_bounds(x: int, y: int) -> bool:
        if width is None or height is None:
            return x >= 0 and y >= 0
        return 0 <= x < width and 0 <= y < height

    if verb == "ink":
        sub = re.match(r"([A-Za-z_]+)\b(.*)$", rest)
        sub_v = DRAW_ALIASES.get(sub.group(1).lower(), sub.group(1).lower()) if sub else ""
        if sub_v not in DRAW_VERBS:
            return None if verb_word[0].isupper() else bad("ink needs a draw shape")
        verb, rest = sub_v, sub.group(2).strip()

    # Element references (#N)
    if verb == "focus" or (verb in {"press", "click", "type", "point"} and rest.startswith("#")):
        em = _ELEMENT.match(rest)
        if not em:
            return None if verb_word[0].isupper() else bad(f"{verb} needs #N")
        n = int(em.group(1))
        tail = em.group(2).strip()
        if elements is None or not isinstance(elements.get(n), dict):
            return bad(f"no element #{n} in the table")
        el = elements.get(n)
        if verb == "type":
            if tail.startswith(":"):
                tail = tail[1:].strip()
            text = _unquote(tail)
            if not text:
                return bad('type #N needs quoted text: type #N "text"')
            return FreefallCommand("el_type", {"el": n, "element": el, "text": text, "table": getattr(elements, "table", None)}, raw, index)
        if verb == "point":
            lbl = _label(tail) or ""
            return FreefallCommand("el_point", {"el": n, "element": el, "label": lbl, "table": getattr(elements, "table", None)}, raw, index)
        kind = "el_focus" if verb == "focus" else "el_press"
        if kind != "el_focus" and el.get("enabled") is False:
            return bad(f"element #{n} is disabled")
        return FreefallCommand(kind, {"el": n, "element": el, "table": getattr(elements, "table", None)}, raw, index)

    # Semantic @"target" live pointer refs (click @"Search", double @"folder", move @"menu", scroll @"list" 0 5)
    if verb in {"click", "double", "move", "scroll"} and rest.startswith("@"):
        sm = _SEMANTIC_REF.match(rest)
        if sm:
            t_desc = sm.group(1) or sm.group(2) or sm.group(3)
            rem = rest[sm.end():].strip().split()
            args: Dict[str, Any] = {"target_ref": t_desc}
            if verb == "click":
                button = "right" if verb_raw in {"rightclick", "right_click"} else "left"
                count = 1
                for tok in rem:
                    tl = tok.lower()
                    if tl in {"left", "right", "middle"}:
                        button = tl
                    elif re.fullmatch(r"x[1-3]", tl):
                        count = int(tl[1:])
                args["button"] = button
                args["count"] = count
            elif verb == "scroll":
                nums = _nums(rem, 2) or [0, 5]
                args["dx"], args["dy"] = nums[0], nums[1]
            return FreefallCommand(verb, args, raw, index)

    if verb == "point" and re.match(_NUM, rest):
        pm = re.match(rf"^({_NUM})[\s,]+({_NUM})(.*)$", rest, re.S)
        xy = _nums([pm.group(1), pm.group(2)], 2) if pm else None
        if xy is None or not in_bounds(*xy):
            return bad("point X Y out of bounds")
        lbl = _label(pm.group(3)) or ""
        return FreefallCommand("point_at", {"x": xy[0], "y": xy[1], "label": lbl}, raw, index)

    if verb in DRAW_VERBS:
        return _parse_draw_line(verb, verb_word, rest, raw, index, in_bounds, elements)

    if verb in STRING_VERBS:
        if rest.startswith(":"):
            rest = rest[1:].strip()
        if _unterminated_quote(rest):
            return bad("unterminated quoted string")
        text = _unquote(rest)
        if verb == "type" and not text:
            return bad("type needs text")
        if verb == "type" and len(text) > MAX_TYPE_CHARS:
            return bad(f"type exceeds {MAX_TYPE_CHARS} chars")
        if verb == "open":
            if not text.strip() or len(text) > MAX_OPEN_CHARS:
                return bad("open needs an application name, folder, or URL")
            if err_link := link_error(text):
                return bad(err_link)
        return FreefallCommand(verb, {"text": text}, raw, index)

    tokens = [t for t in re.split(r"[\s,]+", rest) if t]

    if verb in {"move", "double"}:
        xy = _nums(tokens, 2)
        if xy is None:
            return bad(f"{verb} needs X Y") if tokens and re.match(_NUM, tokens[0]) else None
        if not in_bounds(*xy):
            return bad(f"point {xy[0]},{xy[1]} outside screenshot")
        return FreefallCommand(verb, {"x": xy[0], "y": xy[1]}, raw, index)

    if verb == "click":
        xy = _nums(tokens, 2)
        if xy is None:
            return bad("click needs X Y") if tokens and re.match(_NUM, tokens[0]) else None
        if not in_bounds(*xy):
            return bad(f"point {xy[0]},{xy[1]} outside screenshot")
        button = "right" if verb_raw in {"rightclick", "right_click"} else "left"
        count = 1
        for tok in tokens[2:]:
            tl = tok.lower()
            if tl in {"left", "right", "middle"}:
                button = tl
            elif re.fullmatch(r"x[1-3]", tl):
                count = int(tl[1:])
            else:
                return bad(f"unknown click option {tok!r}")
        return FreefallCommand("click", {"x": xy[0], "y": xy[1], "button": button, "count": count}, raw, index)

    if verb == "drag":
        v = _nums(tokens, 4)
        if v is None or not (in_bounds(v[0], v[1]) and in_bounds(v[2], v[3])):
            return bad("drag needs in-bounds X1 Y1 X2 Y2")
        return FreefallCommand("drag", {"x1": v[0], "y1": v[1], "x2": v[2], "y2": v[3]}, raw, index)

    if verb == "scroll":
        v = _nums(tokens, 4)
        if v is None or not in_bounds(v[0], v[1]):
            return bad("scroll needs X Y DX DY")
        return FreefallCommand("scroll", {"x": v[0], "y": v[1], "dx": v[2], "dy": v[3]}, raw, index)

    if verb == "inspect":
        v = _nums(tokens, 4)
        if v is None or v[2] <= 0 or v[3] <= 0:
            return bad("inspect needs X Y W H")
        return FreefallCommand("inspect", {"x": v[0], "y": v[1], "w": v[2], "h": v[3]}, raw, index)

    if verb == "copy":
        v = _nums(tokens, 4)
        if v is None or v[2] < MIN_COPY_PX or v[3] < MIN_COPY_PX or not in_bounds(v[0], v[1]):
            return bad("copy needs valid X Y W H")
        return FreefallCommand("copy", {"x": v[0], "y": v[1], "w": v[2], "h": v[3]}, raw, index)

    if verb == "snap":
        if not tokens:
            return bad("snap needs position (left|right|top|bottom|...)")
        pos = tokens[0].lower().replace("-", "_")
        if pos not in _SNAP_POSITIONS:
            return bad(f"unknown snap position {pos!r}")
        target = _unquote(" ".join(tokens[1:])).strip() if len(tokens) > 1 else ""
        return FreefallCommand("snap", {"position": pos, "target": target}, raw, index)

    if verb == "press":
        if not tokens:
            return bad("press needs KEY[+KEY]")
        combo = parse_combo(rest.replace(" ", "")) if "+" in rest else parse_combo(tokens[0])
        if combo is None:
            return bad(f"unknown key in {rest!r}")
        return FreefallCommand("press", {"keys": combo}, raw, index)

    if verb in {"hold", "release"}:
        if not tokens:
            return bad(f"{verb} needs KEY or mouse")
        if tokens[0].lower() == "mouse":
            btn = tokens[1].lower() if len(tokens) > 1 else "left"
            if btn not in {"left", "right", "middle"}:
                return bad(f"unknown mouse button {btn!r}")
            return FreefallCommand(verb, {"key": "mouse", "button": btn, "modifier": False}, raw, index)
        if verb == "release" and tokens[0].lower() == "all":
            return FreefallCommand("release", {"key": "all"}, raw, index)
        k = normalize_key(tokens[0])
        if k is None:
            return bad(f"unknown key {tokens[0]!r}")
        return FreefallCommand(verb, {"key": k, "modifier": k in MODIFIERS}, raw, index)

    if verb == "wait":
        v = _nums(tokens, 1)
        if v is None or not (0 <= v[0] <= MAX_WAIT_MS):
            return bad(f"wait must be 0-{MAX_WAIT_MS} ms")
        return FreefallCommand("wait", {"ms": v[0]}, raw, index)

    if verb == "task":
        sub, _, tail = rest.partition(" ")
        sub = sub.lower()
        if sub == "add":
            txt = _unquote(tail)
            if not txt:
                return bad("task add needs text")
            return FreefallCommand("task", {"op": "add", "text": txt}, raw, index)
        if sub in {"activate", "done"}:
            tid = tail.strip().strip('"')
            if not re.fullmatch(r"[0-9]{1,18}", tid):
                return bad(f"task {sub} needs numeric id")
            return FreefallCommand("task", {"op": sub, "id": int(tid)}, raw, index)
        return bad("task needs add|activate|done")

    return None


def grid_to_frame(cmd: FreefallCommand, width: int, height: int) -> FreefallCommand:
    """Convert `norm1000` (0-1000) coordinates in a parsed command to frame pixels."""
    if cmd.verb not in COORD_VERBS or "target_ref" in cmd.args:
        return cmd
    a = dict(cmd.args)
    for kx, ky in (("x", "y"), ("x1", "y1"), ("x2", "y2")):
        if kx in a and ky in a:
            a[kx] = grid_to_px(int(a[kx]), width)
            a[ky] = grid_to_px(int(a[ky]), height)
    if cmd.verb in RECT_VERBS and "w" in a and "h" in a:
        a["w"] = grid_len_to_px(int(a["w"]), width)
        a["h"] = grid_len_to_px(int(a["h"]), height)
    if cmd.verb == "circle" and "r" in a:
        a["r"] = grid_len_to_px(int(a["r"]), round((width + height) / 2))
    if cmd.verb in ("stroke", "pen", "marker") and isinstance(a.get("points"), list):
        a["points"] = [(grid_to_px(int(px), width), grid_to_px(int(py), height)) for px, py in a["points"]]
    return FreefallCommand(cmd.verb, a, cmd.raw, cmd.index, source=cmd.raw)


@dataclass
class FreefallLineParser:
    """Incremental line-by-line Freefall command parser with grid translation."""

    width: Optional[int] = None
    height: Optional[int] = None
    space: str = PIXELS
    elements: Any = None
    buffer: str = ""
    count: int = 0
    in_fence: bool = False
    prose: List[str] = field(default_factory=list)

    def feed(self, chunk: str) -> List[FreefallParsed]:
        self.buffer += chunk
        out: List[FreefallParsed] = []
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            out.extend(self._line(line))
        return out

    def flush(self) -> List[FreefallParsed]:
        line, self.buffer = self.buffer, ""
        return self._line(line) if line.strip() else []

    def _line(self, line: str) -> List[FreefallParsed]:
        stripped = line.strip()
        if stripped.startswith("```"):
            self.in_fence = not self.in_fence
            rest = stripped.lstrip("`").strip()
            if not rest or (re.fullmatch(r"[A-Za-z0-9_-]+", rest) and rest.lower() not in VERBS):
                return []
            line = rest
        if self.space == NORM1000 and self.width and self.height:
            p = parse_line(line, width=GRID + 1, height=GRID + 1, index=self.count, elements=self.elements)
            if isinstance(p, FreefallCommand):
                p = grid_to_frame(p, self.width, self.height)
        else:
            p = parse_line(line, width=self.width, height=self.height, index=self.count, elements=self.elements)
        if p is None:
            if stripped:
                self.prose.append(stripped)
            return []
        self.count += 1
        return [p]


def parse_all(
    text: str,
    *,
    width: Optional[int] = None,
    height: Optional[int] = None,
    space: str = PIXELS,
    elements: Any = None,
) -> List[FreefallParsed]:
    p = FreefallLineParser(width=width, height=height, space=space, elements=elements)
    return p.feed(text) + p.flush()
