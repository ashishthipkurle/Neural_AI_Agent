"""
Interactive Desktop Overlay & Visual Annotations Engine (Phase 11 / Spec Part H).

Maintains live status labels, cursor/click/drag indicators, screen-coordinate
annotations (circle, arrow, rect, underline, text, diagram step), and appearance
settings, broadcasting state cleanly over WebSocket (`/api/ws`) to Electron's
transparent `overlayWindow`.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("computer_use.overlay")

OVERLAY_STATUS_LABELS: Dict[str, str] = {
    "observing": "Indra is observing",
    "listening": "Indra is listening",
    "planning": "Indra is planning",
    "interacting": "Indra is interacting",
    "verifying": "Indra is verifying",
    "waiting_user": "Indra is waiting for user input",
    "paused": "Indra is paused",
    "stopped": "Indra is stopped",
}


@dataclass
class OverlaySettings:
    """User-customizable appearance & interaction settings for the desktop overlay."""

    visible: bool = True
    click_through: bool = True
    show_status: bool = True
    show_annotations: bool = True
    text_color: str = "#f8fafc"
    bg_color: str = "rgba(15, 23, 42, 0.88)"
    accent_color: str = "#10b981"
    opacity: float = 0.94
    font_size: int = 13
    position: str = "bottom_right"  # top_left | top_right | bottom_left | bottom_right | top | bottom
    animation_speed: str = "normal"  # slow | normal | fast
    annotation_duration_sec: float = 6.0
    cursor_indicator_size: int = 20

    def to_dict(self) -> Dict[str, Any]:
        return {
            "visible": self.visible,
            "click_through": self.click_through,
            "show_status": self.show_status,
            "show_annotations": self.show_annotations,
            "text_color": self.text_color,
            "bg_color": self.bg_color,
            "accent_color": self.accent_color,
            "opacity": round(max(0.15, min(1.0, self.opacity)), 2),
            "font_size": max(10, min(28, int(self.font_size))),
            "position": self.position,
            "animation_speed": self.animation_speed,
            "annotation_duration_sec": round(max(0.5, min(60.0, self.annotation_duration_sec)), 1),
            "cursor_indicator_size": max(8, min(64, int(self.cursor_indicator_size))),
        }


@dataclass
class OverlayAnnotation:
    """Single geometric/text visual annotation anchored in physical screen pixels."""

    id: str
    kind: str  # circle | arrow | rect | ellipse | highlight | underline | text | card | answer | stroke | pen | marker | click | drag | step
    x1: int
    y1: int
    x2: Optional[int] = None
    y2: Optional[int] = None
    radius: int = 28
    label: str = ""
    color: str = "#10b981"
    step_num: Optional[int] = None
    points: List[Tuple[int, int]] = field(default_factory=list)
    created_mono: float = field(default_factory=time.monotonic)
    expires_mono: float = 0.0

    def to_dict(self, now_mono: Optional[float] = None) -> Dict[str, Any]:
        now = time.monotonic() if now_mono is None else now_mono
        ttl_ms = max(0, int((self.expires_mono - now) * 1000)) if self.expires_mono > 0 else 5000
        return {
            "id": self.id,
            "kind": self.kind,
            "x1": self.x1,
            "y1": self.y1,
            "x2": self.x2,
            "y2": self.y2,
            "radius": self.radius,
            "label": self.label,
            "color": self.color,
            "step_num": self.step_num,
            "points": [[int(px), int(py)] for px, py in self.points],
            "ttl_ms": ttl_ms,
        }


_FREEFALL_COLOR_MAP: Dict[str, str] = {
    "red": "#ef4444",
    "orange": "#f97316",
    "yellow": "#eab308",
    "green": "#10b981",
    "mint": "#34d399",
    "teal": "#14b8a6",
    "cyan": "#06b6d4",
    "blue": "#3b82f6",
    "indigo": "#6366f1",
    "purple": "#a855f7",
    "pink": "#ec4899",
    "brown": "#a16207",
    "gray": "#94a3b8",
    "white": "#f8fafc",
    "black": "#0f172a",
}


class OverlayEngine:
    """Manages desktop overlay annotations, live status, cursor indicators, and WS push."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._settings = OverlaySettings()
        self._status: str = "stopped"
        self._status_detail: str = ""
        self._cursor: Dict[str, Any] = {"x": 0, "y": 0, "target_x": None, "target_y": None, "active": False}
        self._annotations: List[OverlayAnnotation] = []
        self._ws_manager: Any = None
        self._event_loop: Optional[asyncio.AbstractEventLoop] = None

    def bind_ws(self, *, ws_manager: Any = None, event_loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
        with self._lock:
            if ws_manager is not None:
                self._ws_manager = ws_manager
            if event_loop is not None:
                self._event_loop = event_loop

    def _prune_expired_locked(self, now_mono: Optional[float] = None) -> None:
        now = time.monotonic() if now_mono is None else now_mono
        self._annotations = [a for a in self._annotations if a.expires_mono <= 0 or a.expires_mono > now]

    def set_status(self, status: str, detail: str = "") -> Dict[str, Any]:
        norm = status.strip().lower()
        if norm not in OVERLAY_STATUS_LABELS:
            norm = "observing" if norm == "acting" else "stopped"
        with self._lock:
            self._status = norm
            self._status_detail = detail[:140]
        self.broadcast_sync()
        return self.get_payload()

    def update_settings(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            for k, v in patch.items():
                if v is None or not hasattr(self._settings, k):
                    continue
                if k in ("visible", "click_through", "show_status", "show_annotations"):
                    setattr(self._settings, k, bool(v))
                elif k in ("font_size", "cursor_indicator_size"):
                    setattr(self._settings, k, int(v))
                elif k in ("opacity", "annotation_duration_sec"):
                    setattr(self._settings, k, float(v))
                else:
                    setattr(self._settings, k, str(v))
        self.broadcast_sync()
        return self.get_payload()

    def set_cursor_indicator(
        self,
        *,
        x: int,
        y: int,
        target_x: Optional[int] = None,
        target_y: Optional[int] = None,
        active: bool = True,
    ) -> None:
        with self._lock:
            self._cursor = {
                "x": int(x),
                "y": int(y),
                "target_x": int(target_x) if target_x is not None else None,
                "target_y": int(target_y) if target_y is not None else None,
                "active": bool(active),
            }
        self.broadcast_sync()

    def add_annotation(
        self,
        *,
        kind: str,
        x1: int,
        y1: int,
        x2: Optional[int] = None,
        y2: Optional[int] = None,
        radius: int = 28,
        label: str = "",
        color: Optional[str] = None,
        step_num: Optional[int] = None,
        points: Optional[List[Tuple[int, int]]] = None,
        duration_sec: Optional[float] = None,
        replace_existing: bool = False,
    ) -> OverlayAnnotation:
        now = time.monotonic()
        max_lbl = 1500 if kind in ("answer", "card") else 120
        with self._lock:
            self._prune_expired_locked(now)
            if replace_existing:
                self._annotations.clear()
            dur = float(duration_sec) if duration_sec is not None else self._settings.annotation_duration_sec
            ann = OverlayAnnotation(
                id=f"ann-{uuid.uuid4().hex[:8]}",
                kind=kind,
                x1=int(x1),
                y1=int(y1),
                x2=int(x2) if x2 is not None else None,
                y2=int(y2) if y2 is not None else None,
                radius=max(2, int(radius)),
                label=label[:max_lbl],
                color=color or self._settings.accent_color,
                step_num=step_num,
                points=[(int(px), int(py)) for px, py in (points or [])],
                created_mono=now,
                expires_mono=now + max(0.5, dur),
            )
            self._annotations.append(ann)
            # Keep active annotations bounded cleanly
            if len(self._annotations) > 20:
                self._annotations = self._annotations[-20:]
        self.broadcast_sync()
        return ann

    def highlight_target(
        self,
        *,
        bounds: Tuple[int, int, int, int],
        label: str = "",
        step_num: Optional[int] = None,
        duration_sec: Optional[float] = None,
        clear_previous: bool = True,
        include_arrow: bool = True,
    ) -> List[OverlayAnnotation]:
        """Draw target highlight (plus pointer arrow when explaining location) over a real desktop target."""
        x1, y1, x2, y2 = [int(v) for v in bounds]
        cx = (x1 + x2) // 2
        cy = (y1 + y2) // 2
        radius = max(18, min(56, max(x2 - x1, y2 - y1) // 2 + 8))
        now = time.monotonic()
        with self._lock:
            if clear_previous:
                self._annotations.clear()
            dur = float(duration_sec) if duration_sec is not None else self._settings.annotation_duration_sec
            color = self._settings.accent_color
            items = [
                OverlayAnnotation(
                    id=f"ann-{uuid.uuid4().hex[:8]}",
                    kind="circle",
                    x1=cx,
                    y1=cy,
                    radius=radius,
                    label=label[:120] if include_arrow else "",
                    color=color,
                    step_num=step_num,
                    created_mono=now,
                    expires_mono=now + dur,
                ),
            ]
            if include_arrow:
                items.insert(
                    0,
                    OverlayAnnotation(
                        id=f"ann-{uuid.uuid4().hex[:8]}",
                        kind="rect",
                        x1=x1,
                        y1=y1,
                        x2=x2,
                        y2=y2,
                        label="",
                        color=color,
                        created_mono=now,
                        expires_mono=now + dur,
                    ),
                )
                items.append(
                    OverlayAnnotation(
                        id=f"ann-{uuid.uuid4().hex[:8]}",
                        kind="arrow",
                        x1=max(20, x1 - 70),
                        y1=max(20, y1 - 55),
                        x2=x1 + max(4, (x2 - x1) // 4),
                        y2=y1 + max(4, (y2 - y1) // 4),
                        label=label[:120],
                        color=color,
                        created_mono=now,
                        expires_mono=now + dur,
                    ),
                )
            self._annotations.extend(items)
        self.broadcast_sync()
        return items

    def erase_annotation(self, tag: Optional[str] = None, *, bounds: Optional[Tuple[int, int, int, int]] = None) -> Dict[str, Any]:
        """Erase named `@id` annotations, annotations inside `bounds`, or all annotations."""
        with self._lock:
            if tag:
                clean_tag = str(tag).lstrip("@").strip()
                self._annotations = [a for a in self._annotations if not a.label.startswith(f"[{clean_tag}]") and a.id != clean_tag]
            elif bounds is not None:
                bx, by, bw, bh = bounds
                bx2, by2 = bx + bw, by + bh
                self._annotations = [
                    a for a in self._annotations
                    if not (bx <= a.x1 <= bx2 and by <= a.y1 <= by2)
                ]
            else:
                self._annotations.clear()
        self.broadcast_sync()
        return self.get_payload()

    def render_freefall_draw(self, verb: str, args: Dict[str, Any]) -> Dict[str, Any]:
        """Translate Freefall draw verbs (`box`, `circle`, `arrow`, `step`, `label`, `card`, `answer`, etc.) onto OverlayEngine."""
        v = str(verb or "").strip().lower()
        if v == "clear":
            return self.clear_annotations()
        if v == "erase":
            if args.get("id"):
                return self.erase_annotation(str(args["id"]))
            if all(k in args for k in ("x", "y", "w", "h")):
                return self.erase_annotation(bounds=(int(args["x"]), int(args["y"]), int(args["w"]), int(args["h"])))
            return self.clear_annotations()

        raw_color = str(args.get("color") or "").strip().lower()
        color = _FREEFALL_COLOR_MAP.get(raw_color, raw_color if raw_color.startswith("#") else self._settings.accent_color)
        dur = 60.0 if args.get("keep") else None
        raw_id = str(args.get("id") or "").strip()
        label = str(args.get("label") or args.get("text") or "").strip()
        if raw_id:
            # Remove any earlier shape with the same @id so replacements animate smoothly
            self.erase_annotation(raw_id)
            label = f"[{raw_id}] {label}".strip() if label else f"[{raw_id}]"

        if v in ("box", "highlight", "ellipse"):
            x, y = int(args.get("x", 0)), int(args.get("y", 0))
            w, h = max(8, int(args.get("w", 40))), max(8, int(args.get("h", 30)))
            k_out = "ellipse" if v == "ellipse" else "rect"
            ann = self.add_annotation(kind=k_out, x1=x, y1=y, x2=x + w, y2=y + h, label=label, color=color, duration_sec=dur)
            return ann.to_dict()
        if v == "circle":
            ann = self.add_annotation(kind="circle", x1=int(args.get("x", 0)), y1=int(args.get("y", 0)), radius=max(8, int(args.get("r", 24))), label=label, color=color, duration_sec=dur)
            return ann.to_dict()
        if v in ("arrow", "line"):
            ann = self.add_annotation(kind="arrow", x1=int(args.get("x1", 0)), y1=int(args.get("y1", 0)), x2=int(args.get("x2", 0)), y2=int(args.get("y2", 0)), label=label, color=color, duration_sec=dur)
            return ann.to_dict()
        if v == "step":
            ann = self.add_annotation(kind="step", x1=int(args.get("x", 0)), y1=int(args.get("y", 0)), radius=20, label=label, color=color, step_num=int(args.get("step", 1)), duration_sec=dur)
            return ann.to_dict()
        if v in ("stroke", "pen", "marker"):
            pts = [(int(p[0]), int(p[1])) for p in (args.get("points") or []) if len(p) >= 2]
            if len(pts) >= 2:
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                stroke_w = int(args.get("width", 14 if v == "marker" else 4))
                ann = self.add_annotation(
                    kind=v,
                    x1=min(xs),
                    y1=min(ys),
                    x2=max(xs),
                    y2=max(ys),
                    radius=stroke_w,
                    label=label,
                    color=color,
                    points=pts,
                    duration_sec=dur,
                )
                return ann.to_dict()
            return {}
        if v == "point_at":
            px, py = int(args.get("x", 0)), int(args.get("y", 0))
            ann = self.add_annotation(kind="circle", x1=px, y1=py, radius=24, label=label, color=color, duration_sec=dur)
            self.set_cursor_indicator(x=px, y=py, target_x=px, target_y=py, active=True)
            return ann.to_dict()
        if v in ("answer", "card"):
            ax = int(args.get("x", 48))
            ay = int(args.get("y", 72))
            ann = self.add_annotation(kind=v, x1=ax, y1=ay, label=label[:1500], color=color, duration_sec=dur or 16.0)
            return ann.to_dict()
        # label | text
        ax = int(args.get("x", 40))
        ay = int(args.get("y", 40))
        ann = self.add_annotation(kind="text", x1=ax, y1=ay, label=label[:120], color=color, duration_sec=dur)
        return ann.to_dict()

    def clear_annotations(self) -> Dict[str, Any]:
        with self._lock:
            self._annotations.clear()
            self._cursor["active"] = False
        self.broadcast_sync()
        return self.get_payload()

    def get_payload(self) -> Dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            return {
                "type": "computer_overlay_sync",
                "status": self._status,
                "status_label": OVERLAY_STATUS_LABELS.get(self._status, "Neural"),
                "status_detail": self._status_detail,
                "visible": self._settings.visible,
                "click_through": self._settings.click_through,
                "settings": self._settings.to_dict(),
                "cursor": dict(self._cursor),
                "annotations": [a.to_dict(now) for a in self._annotations],
            }

    def broadcast_sync(self) -> None:
        with self._lock:
            mgr = self._ws_manager
            loop = self._event_loop
        if mgr is None or loop is None or loop.is_closed():
            return
        try:
            payload = self.get_payload()
            asyncio.run_coroutine_threadsafe(mgr.broadcast(payload), loop)
        except Exception:
            pass
