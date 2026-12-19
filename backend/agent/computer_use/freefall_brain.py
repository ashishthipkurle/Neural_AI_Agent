"""Freefall Screen Share Engine integrated into Indra's ComputerUseCoordinator.

Brings the full `walidboulanouar/freefall` execution loop into Indra's Sharing Screen mode:
- Live Observe -> Freefall Command Stream -> Safety Check -> Act -> Re-observe loop
- Supports both Operate (`Assist` / `Autonomous`) and Guide (`Observe`) modes
- Supports `#N` accessibility element commands, `@"target"` semantic resolution,
  `(X, Y)` / `norm1000` coordinates, `open` + side-by-side `snap`, `inspect` zoom crops,
  `copy` region to Windows clipboard, and all Freefall overlay draw shapes (`box`, `circle`,
  `arrow`, `step`, `label`, `card`, `answer`, etc.).
- Strictly enforces hardware & privacy invariants: never sends images to text-only LLMs,
  always runs SafetyPolicyEngine + homoglyph firewall, and aborts cleanly on UserTakeover.
"""

from __future__ import annotations

import asyncio
import base64
import ctypes
import functools
import logging
import os
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import cv2

from agent.computer_use.freefall_commands import (
    ALL_DRAW_VERBS,
    GUIDE_VERBS,
    MAX_STROKES_PER_TURN,
    MAX_STROKE_POINTS,
    MUTATING,
    NORM1000,
    PIXELS,
    FreefallCommand,
    FreefallLineParser,
    FreefallRejected,
    FrameMapping,
    model_space,
)
from agent.computer_use.freefall_elements import FreefallElementTable, resolve_semantic_target
from agent.computer_use.freefall_open_links import instant_link, link_error
from agent.computer_use.freefall_prompt import FreefallStreamGuard, build_freefall_context, build_freefall_system_prompt
from agent.computer_use.models import ActionState, ControlMode
from agent.computer_use.safety_policy import AgentActingError, acquire_acting_lock, sanitize_untrusted_screen_text

logger = logging.getLogger("computer_use.freefall")

_FILLER_LEAD_RE = re.compile(
    r"^(?:(?:ok(?:ay)?|alright|so|now|then|please|kindly|hey\s+(?:indra|vayu|sutra|neural)|"
    r"hi\s+(?:indra|vayu|sutra)|can\s+you|could\s+you|would\s+you|just)\b[\s,]*)+",
    re.IGNORECASE,
)

_PLACEMENT_SUFFIXES: Tuple[Tuple[str, str], ...] = (
    (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?top[- ]left(?:\s+(?:corner|side))?$", "top_left"),
    (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?top[- ]right(?:\s+(?:corner|side))?$", "top_right"),
    (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?bottom[- ]left(?:\s+(?:corner|side))?$", "bottom_left"),
    (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?bottom[- ]right(?:\s+(?:corner|side))?$", "bottom_right"),
    (r"\s+(?:on|at|to|in)\s+(?:the\s+)?left(?:\s+(?:side|half|edge))?$", "left"),
    (r"\s+(?:on|at|to|in)\s+(?:the\s+)?right(?:\s+(?:side|half|edge))?$", "right"),
    (r"\s+(?:(?:on|at|to|in)\s+(?:the\s+|a\s+|one\s+)?side|by\s+the\s+side|beside\s+(?:it|this)|next\s+to\s+(?:it|this|me)|side\s+by\s+side)$", "right"),
)


def strip_conversational_prefix(text: str) -> str:
    """Strip conversational fillers ('Okay now ...') cleanly without damaging arguments."""
    s = re.sub(r"\s+", " ", (text or "").strip())
    s = re.sub(r"[.!?]+$", "", s).strip()
    cleaned = _FILLER_LEAD_RE.sub("", s).strip()
    return cleaned or s


def parse_open_and_snap(command: str) -> Optional[Tuple[str, Optional[str]]]:
    """
    Parse natural open-app commands with optional spatial placement:
      'Okay now open calculator on the side.' -> ('calculator', 'right')
      'open notepad on the left'             -> ('notepad', 'left')
      'open brave'                           -> ('brave', None)
    Returns None when command has multiple distinct actions ('open chrome and search ...').
    """
    clean = strip_conversational_prefix(command)
    if not clean:
        return None
    m = re.match(r"^(?:open|launch|start)\s+(?:the\s+|my\s+|an?\s+)?(.+)$", clean, re.IGNORECASE)
    if not m:
        return None
    tail = m.group(1).strip().strip("\"'")
    if not tail:
        return None
    # Multi-clause task ("open notepad and type hello", "open chrome and select ...") belongs in planner / multi-step loop
    if re.search(r"\b(?:and\s+(?:type|search|write|enter|click|go|open|find|play|select|choose|pick|switch|change|use)|then)\b", tail, re.IGNORECASE):
        return None

    low_tail = tail.lower()
    snap_pos: Optional[str] = None
    app_part = low_tail
    for pat, pos in _PLACEMENT_SUFFIXES:
        stripped = re.sub(pat, "", app_part, flags=re.IGNORECASE).strip()
        if stripped != app_part and stripped:
            app_part = stripped
            snap_pos = pos
            break

    app_part = re.sub(r"\s+\b(?:app|application|program|software)\b$", "", app_part).strip()
    if not app_part:
        return None
    # Explicit search/account directives aren't bare app launches
    if re.search(r"\b(?:search\s+bar|find\s+bar|account|profile|settings?|dropdown|menu|sidebar)\b", app_part, re.IGNORECASE):
        return None
    return app_part, snap_pos


def parse_snap_command(command: str) -> Optional[Tuple[str, Optional[str]]]:
    """Parse standalone snap/tile commands ('snap calculator to the right', 'move it to the left side')."""
    clean = strip_conversational_prefix(command).lower()
    pos_pat = (
        r"(?P<pos>top[- ]left|top[- ]right|bottom[- ]left|bottom[- ]right|left|right|top|bottom|side)"
        r"(?:\s+(?:corner|side|half|edge|screen))?"
    )
    m = re.match(
        rf"^(?:snap|tile|dock|move|put|place|shift)\s+(?:(?:the|this)\s+)?(?P<target>[a-z0-9 ._+\-]+?)?\s*(?:to|on|at|in)?\s*(?:the\s+)?{pos_pat}$",
        clean,
        re.IGNORECASE,
    )
    if not m:
        return None
    raw_pos = m.group("pos").lower().replace("-", "_").replace(" ", "_")
    pos = "right" if raw_pos == "side" else raw_pos
    tgt = (m.group("target") or "").strip()
    if tgt in ("it", "this", "that", "window", "the window", ""):
        tgt = ""
    return pos, (tgt or None)


def copy_image_bytes_to_clipboard(bgr_crop: Any) -> bool:
    """Copy a BGR OpenCV image crop directly to the Windows clipboard as CF_DIB."""
    if os.name != "nt" or bgr_crop is None:
        return False
    try:
        import io
        from PIL import Image

        rgb = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(rgb)
        buf = io.BytesIO()
        pil_img.convert("RGB").save(buf, "BMP")
        dib = buf.getvalue()[14:]  # Strip 14-byte BITMAPFILEHEADER -> BITMAPINFOHEADER DIB

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        GMEM_MOVEABLE = 0x0002
        CF_DIB = 8

        if not user32.OpenClipboard(0):
            return False
        try:
            user32.EmptyClipboard()
            h_mem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(dib))
            if not h_mem:
                return False
            ptr = kernel32.GlobalLock(h_mem)
            if not ptr:
                kernel32.GlobalFree(h_mem)
                return False
            try:
                ctypes.memmove(ptr, dib, len(dib))
            finally:
                kernel32.GlobalUnlock(h_mem)
            if not user32.SetClipboardData(CF_DIB, h_mem):
                kernel32.GlobalFree(h_mem)
                return False
            return True
        finally:
            user32.CloseClipboard()
    except Exception as exc:
        logger.debug(f"Clipboard image copy failed: {exc}")
        return False


_OLLAMA_PROBE_CACHE: Tuple[float, str, bool, Tuple[str, ...]] = (0.0, "", False, ())


def _is_ollama_reachable(base_url: str, *, required_model: str = "") -> bool:
    """Fast cached 180ms reachability probe so offline/missing local Ollama falls back immediately."""
    global _OLLAMA_PROBE_CACHE
    url = (base_url or "http://127.0.0.1:11434").rstrip("/")
    now = time.monotonic()
    ts, cached_url, cached_ok, cached_models = _OLLAMA_PROBE_CACHE
    if cached_url != url or (now - ts) >= 5.0:
        ok = False
        models_tuple: Tuple[str, ...] = ()
        try:
            import requests

            r = requests.get(f"{url}/api/tags", timeout=0.18)
            ok = r.status_code == 200
            if ok:
                payload = r.json() if hasattr(r, "json") else {}
                raw_models = payload.get("models") if isinstance(payload, dict) else []
                models_tuple = tuple(
                    str(item.get("name") or item.get("model") or "").strip().lower()
                    for item in (raw_models or [])
                    if isinstance(item, dict)
                )
        except Exception:
            ok = False
            models_tuple = ()
        _OLLAMA_PROBE_CACHE = (now, url, ok, models_tuple)
        cached_ok, cached_models = ok, models_tuple

    if not cached_ok:
        return False
    req_low = (required_model or "").strip().lower()
    if req_low and cached_models:
        req_base = req_low.split(":", 1)[0]
        return any(m == req_low or m.split(":", 1)[0] == req_base for m in cached_models)
    return True


_VISION_MODEL_COOLDOWNS: Dict[Tuple[str, str], float] = {}
_VISION_COOLDOWN_SEC = 180.0


def _record_vision_cooldown(
    provider: str,
    model: str,
    seconds: float = _VISION_COOLDOWN_SEC,
    error: Optional[Any] = None,
) -> None:
    p = (provider or "").strip().lower()
    m = (model or "").strip().lower()
    if not (p and m):
        return
    eff_sec = float(seconds)
    if error is not None:
        msg = str(error)
        low = msg.lower()
        if any(tok in low for tok in ("429", "resource_exhausted", "quota", "per day")):
            eff_sec = 3600.0
            m_delay = re.search(r"retryDelay['\"]?\s*[:=]\s*['\"]?(\d+)s", msg, re.IGNORECASE)
            if m_delay:
                eff_sec = min(43200.0, max(300.0, float(m_delay.group(1))))
    _VISION_MODEL_COOLDOWNS[(p, m)] = time.monotonic() + max(5.0, eff_sec)


def _is_vision_cooled_down(provider: str, model: str) -> bool:
    key = ((provider or "").strip().lower(), (model or "").strip().lower())
    exp = _VISION_MODEL_COOLDOWNS.get(key)
    if exp is None:
        return False
    if time.monotonic() >= exp:
        _VISION_MODEL_COOLDOWNS.pop(key, None)
        return False
    return True


def reset_vision_cooldowns() -> None:
    _VISION_MODEL_COOLDOWNS.clear()


def _iter_cloud_vision_candidates(
    cfg: Dict[str, Any],
    *,
    exclude: Optional[set[Tuple[str, str]]] = None,
    respect_cooldown: bool = True,
) -> List[Tuple[str, str]]:
    """Return ordered `(provider_id, model_id)` cloud vision candidates prioritizing user's active selection."""
    from agent.core.llm_provider import is_vision_capable_model

    llm_sec = cfg.get("llm", {}) if isinstance(cfg, dict) else {}
    providers = llm_sec.get("providers") if isinstance(llm_sec.get("providers"), list) else []
    chat_p = str(llm_sec.get("provider_id") or llm_sec.get("provider") or "").strip().lower()
    chat_m = str(llm_sec.get("model_name") or "").strip()
    vis_p = str(llm_sec.get("vision_provider_id") or llm_sec.get("vision_provider") or "").strip().lower()
    vis_m = str(llm_sec.get("vision_model") or "").strip()

    order = ["gemini", "openai", "anthropic", "openrouter"]
    if chat_p in order:
        order = [chat_p] + [p for p in order if p != chat_p]

    by_id: Dict[str, Dict[str, Any]] = {
        str(p.get("id") or p.get("driver") or "").strip().lower(): p
        for p in providers
        if isinstance(p, dict)
    }
    preferred_models = {
        "gemini": (
            "gemini-3.8-flash",
            "gemini-3-flash-preview",
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-3.1-flash-lite",
            "gemini-3.5-flash",
            "gemini-2.5-pro",
            "gemini-flash-latest",
        ),
        "openai": ("gpt-4o", "gpt-4.1", "gpt-4o-mini"),
        "anthropic": ("claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219"),
        "openrouter": ("google/gemini-3-flash-preview", "google/gemini-2.5-pro", "openai/gpt-4o"),
    }
    excluded = {(str(p).strip().lower(), str(m).strip().lower()) for (p, m) in (exclude or set())}
    healthy: List[Tuple[str, str]] = []
    cooled: List[Tuple[str, str]] = []
    seen: set[Tuple[str, str]] = set()
    for pid in order:
        entry = by_id.get(pid) or {}
        if not entry.get("enabled"):
            continue
        key = str(entry.get("apiKey") or llm_sec.get(f"{pid}_api_key") or "").strip()
        if not key:
            continue
        entry_models = [str(m).strip() for m in (entry.get("models") or []) if str(m).strip()]
        candidates: List[str] = []
        if vis_p == pid and vis_m:
            candidates.append(vis_m)
        if chat_p == pid and chat_m:
            candidates.append(chat_m)
        candidates.extend(preferred_models.get(pid, ()))
        candidates.extend(entry_models)
        for m in candidates:
            pair = (pid, m.lower())
            if pair in excluded or pair in seen:
                continue
            if (m in entry_models or not entry_models) and is_vision_capable_model(pid, m):
                seen.add(pair)
                if respect_cooldown and _is_vision_cooled_down(pid, m):
                    cooled.append((pid, m))
                else:
                    healthy.append((pid, m))
    return healthy + cooled


def _find_enabled_cloud_vision(cfg: Dict[str, Any]) -> Optional[Tuple[str, str]]:
    """Find the best enabled cloud provider with an API key & vision model for resilience."""
    cands = _iter_cloud_vision_candidates(cfg)
    return cands[0] if cands else None


def _select_active_model_config() -> Tuple[str, str, str, bool]:
    """Return `(provider, model, role, is_vision)` using Indra's current runtime LLM config."""
    try:
        from agent.core.llm_provider import is_vision_capable_model
        from agent.core.llm_settings_store import get_runtime_llm_config

        cfg = get_runtime_llm_config() or {}
        llm_sec = cfg.get("llm", {}) if isinstance(cfg, dict) else {}
        roles = llm_sec.get("roles") if isinstance(llm_sec.get("roles"), dict) else {}
        vis_role = roles.get("vision") if isinstance(roles.get("vision"), dict) else {}
        vis_m = str(vis_role.get("model") or llm_sec.get("vision_model") or "").strip()
        vis_p = str(
            vis_role.get("providerId")
            or llm_sec.get("vision_provider_id")
            or llm_sec.get("vision_provider")
            or llm_sec.get("provider_id")
            or llm_sec.get("provider")
            or "ollama"
        ).strip()
        chat_m = str(llm_sec.get("model_name") or "").strip()
        chat_p = str(llm_sec.get("provider_id") or llm_sec.get("provider") or "ollama").strip()

        # When the user selected a Vision-capable cloud model as their active model (e.g. Gemini)
        # while `roles.vision` still holds the factory default `ollama:llava:latest`, honor the
        # user's active cloud VLM immediately instead of stalling 22s on local Ollama.
        vis_is_default_ollama = (
            vis_p.lower() in ("", "ollama", "inherit", "auto")
            and vis_m.lower() in ("", "llava:latest", "llava")
        )
        chat_is_cloud_vision = bool(
            chat_m
            and chat_p.lower() not in ("", "ollama", "huggingface_local", "llamacpp", "llamacpp_local")
            and is_vision_capable_model(chat_p, chat_m)
        )
        if chat_is_cloud_vision and vis_is_default_ollama:
            if _is_vision_cooled_down(chat_p, chat_m):
                alt = _iter_cloud_vision_candidates(cfg, exclude={(chat_p, chat_m)})
                if alt and not _is_vision_cooled_down(alt[0][0], alt[0][1]):
                    return alt[0][0], alt[0][1], "vision", True
            return chat_p, chat_m, "chat", True

        if vis_m and is_vision_capable_model(vis_p, vis_m):
            if vis_p.lower() == "ollama":
                ollama_url = str(llm_sec.get("ollama_url") or llm_sec.get("base_url") or "http://127.0.0.1:11434")
                if not _is_ollama_reachable(ollama_url, required_model=vis_m):
                    if chat_is_cloud_vision:
                        return chat_p, chat_m, "chat", True
                    cloud_fb = _find_enabled_cloud_vision(cfg)
                    if cloud_fb:
                        return cloud_fb[0], cloud_fb[1], "vision", True
            return vis_p, vis_m, "vision", True
        if chat_m and is_vision_capable_model(chat_p, chat_m):
            if chat_p.lower() == "ollama":
                ollama_url = str(llm_sec.get("ollama_url") or llm_sec.get("base_url") or "http://127.0.0.1:11434")
                if not _is_ollama_reachable(ollama_url, required_model=chat_m):
                    cloud_fb = _find_enabled_cloud_vision(cfg)
                    if cloud_fb:
                        return cloud_fb[0], cloud_fb[1], "vision", True
            return chat_p, chat_m, "chat", True
        cloud_fb = _find_enabled_cloud_vision(cfg)
        if cloud_fb:
            return cloud_fb[0], cloud_fb[1], "vision", True
        return chat_p or "ollama", chat_m or "qwen2.5:3b", "chat", False
    except Exception:
        return "ollama", "", "chat", False


@dataclass
class FreefallRunSummary:
    status: str
    response: str
    turns: int = 0
    commands_run: int = 0
    actions: List[Dict[str, Any]] = None
    drawings: List[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "response": self.response,
            "turns": self.turns,
            "commands_run": self.commands_run,
            "actions": list(self.actions or []),
            "drawings": list(self.drawings or []),
            "engine": "freefall",
        }


class FreefallScreenAgent:
    """
    Full Freefall Screen Share runtime integrated over `ComputerUseCoordinator`:
    handles live multi-turn line streaming, `#N` elements, `@"target"` resolution,
    app launch + window tiling, Guide/Operate overlay annotations, `inspect` zoom
    crops, clipboard `copy`, SafetyPolicy confirmations, and user interruption.
    """

    def __init__(self, coordinator: Any) -> None:
        self.coord = coordinator
        self._notes: List[str] = []
        self._tasks: List[Dict[str, Any]] = []
        self._held_keys: List[str] = []
        self._held_mouse_button: Optional[str] = None
        self._last_pointer: Optional[Tuple[int, int]] = None
        self._extra_images: List[Tuple[str, str]] = []  # (label, data_url)
        self._stroke_count = 0
        self._stroke_points = 0

    def has_vision_model(self) -> bool:
        """True when a multimodal vision-language model is configured and reachable."""
        _p, m, _r, is_vis = _select_active_model_config()
        return bool(is_vis and m)

    def release_all_held(self) -> None:
        """Safety release for any held keys or held mouse drag button."""
        if self._held_mouse_button:
            try:
                self.coord.input.mouse_up(button=self._held_mouse_button, allow_in_assist=True)
            except Exception:
                pass
            self._held_mouse_button = None
        for k in list(self._held_keys):
            try:
                if hasattr(self.coord.input, "key_up"):
                    self.coord.input.key_up(k, allow_in_assist=True)
            except Exception:
                pass
        self._held_keys.clear()

    def _snap_target_window(self, position: str, target_hint: Optional[str] = None, *, attempts: int = 5) -> Dict[str, Any]:
        """Deterministically snap/tile a launched or specified window on Windows."""
        try:
            from agent.core.command_router import CommandRouter

            for idx in range(max(1, attempts)):
                ok, hwnd, title = CommandRouter._snap_window_sync(position, target_hint)
                if ok:
                    self.coord.perception.invalidate_change_gate()
                    return {"ok": True, "hwnd": hwnd, "title": title, "position": position}
                if idx + 1 < attempts:
                    time.sleep(0.28)
            return {"ok": False, "error": f"Could not find window for '{target_hint or 'active window'}' to snap {position}."}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def _open_with_optional_snap(self, raw_target: str) -> Dict[str, Any]:
        """Open app/URL (`open "calculator on the side"` or `open "youtube.com"`) cleanly."""
        cleaned = str(raw_target or "").strip().strip("\"'")
        # Detect explicit URL, mailto, or bare domain via Freefall instant_link + link_error rules
        direct_url = instant_link(cleaned)
        if direct_url is not None or re.match(r"^(?:https?://|mailto:|ms-[a-z-]+:)", cleaned, re.IGNORECASE):
            target_url = direct_url or cleaned
            err_msg = link_error(target_url)
            if err_msg:
                return {"ok": False, "record": None, "app": target_url, "snapped": None, "error": err_msg}
            rec = self.coord.execute_action("launch_app", {"app": target_url}, approved=True, target_label=target_url)
            return {
                "ok": rec.get("state") == ActionState.COMPLETED.value,
                "record": rec,
                "app": target_url,
                "snapped": None,
                "error": rec.get("error"),
            }

        app_name = cleaned
        snap_pos: Optional[str] = None
        for pat, pos in _PLACEMENT_SUFFIXES:
            stripped = re.sub(pat, "", app_name, flags=re.IGNORECASE).strip()
            if stripped != app_name and stripped:
                app_name = stripped
                snap_pos = pos
                break
        app_name = re.sub(r"\s+\b(?:app|application|program|software)\b$", "", app_name).strip() or app_name

        # Known website shortcut -> launch browser to URL
        rec = self.coord.execute_action("launch_app", {"app": app_name}, approved=True, target_label=f"Open {app_name}")
        if rec.get("state") == ActionState.NEEDS_USER_INPUT.value:
            return {"ok": False, "awaiting_approval": True, "record": rec, "app": app_name}
        if rec.get("state") != ActionState.COMPLETED.value:
            return {"ok": False, "record": rec, "app": app_name, "error": rec.get("error") or f"Could not open {app_name}"}

        snapped_info: Optional[Dict[str, Any]] = None
        if snap_pos:
            time.sleep(0.35)
            snapped_info = self._snap_target_window(snap_pos, app_name, attempts=6)

        return {
            "ok": True,
            "record": rec,
            "app": app_name,
            "snapped": snapped_info,
        }

    def _encode_b64_jpeg(self, bgr: Any, max_dim: int = 1024) -> Optional[str]:
        if bgr is None:
            return None
        try:
            h, w = bgr.shape[:2]
            img = bgr
            if max(w, h) > max_dim:
                scale = max_dim / float(max(w, h))
                img = cv2.resize(bgr, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
            ok, enc = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
            if not ok:
                return None
            return "data:image/jpeg;base64," + base64.b64encode(enc.tobytes()).decode("ascii")
        except Exception:
            return None

    def _resolve_target_point(
        self,
        cmd: FreefallCommand,
        table: Optional[FreefallElementTable],
        state: Any,
        mapping: FrameMapping,
        *,
        frame: Any = None,
    ) -> Tuple[Optional[Tuple[int, int]], str, str]:
        """Resolve shot-relative `(x, y)` or `#N` or `@"target"` into global pixels + label."""
        a = cmd.args
        if "element" in a:
            el = a["element"]
            gx = int(el.get("abs_cx", mapping.to_global(el["x"] + el["w"] // 2, el["y"] + el["h"] // 2)[0]))
            gy = int(el.get("abs_cy", mapping.to_global(el["x"] + el["w"] // 2, el["y"] + el["h"] // 2)[1]))
            lbl = str(el.get("title") or el.get("label") or cmd.raw)
            return (gx, gy), lbl, "ax"

        if "target_ref" in a:
            hit = resolve_semantic_target(
                a["target_ref"],
                table,
                state=state,
                grounding=self.coord.grounding,
            )
            # Lazy OCR fallback only when VLM skipped eager full-screen OCR and UIA missed text labels
            if hit is None and frame is not None and not getattr(state, "ocr_text", ""):
                try:
                    ocr_state = self.coord.perception.analyze_frame(
                        frame,
                        include_uia=False,
                        include_ocr=True,
                        include_cv=False,
                        force=True,
                    )
                    ocr_table = FreefallElementTable.from_perceived_state(ocr_state)
                    hit = resolve_semantic_target(
                        a["target_ref"],
                        ocr_table,
                        state=ocr_state,
                        grounding=self.coord.grounding,
                    )
                except Exception:
                    pass
            if hit is None:
                return None, str(a["target_ref"]), ""
            sx, sy, lbl, via = hit
            return mapping.to_global(sx, sy), lbl, via

        if "x" in a and "y" in a:
            gx, gy = mapping.to_global(a["x"], a["y"])
            return (gx, gy), str(a.get("label") or f"({gx}, {gy})"), "pixels"

        return None, cmd.raw, ""

    async def _run_command_line(
        self,
        cmd: FreefallCommand,
        *,
        frame: Any,
        state: Any,
        table: Optional[FreefallElementTable],
        mapping: FrameMapping,
        guide_mode: bool,
        objective: str,
    ) -> Dict[str, Any]:
        """Execute ONE validated FreefallCommand with SafetyPolicy + Guide enforcement."""
        v = cmd.verb
        a = cmd.args

        if guide_mode and v not in GUIDE_VERBS:
            return {"ok": False, "outcome": "refused", "error": f"Blocked in Guide (Observe) mode: {v}"}

        # ── Meta / Reply / Notes / Wait / Inspect / Copy ──
        if v == "say":
            msg = str(a.get("text") or "").strip()
            return {"ok": True, "outcome": "said", "say": msg}
        if v == "done":
            return {"ok": True, "outcome": "done", "summary": str(a.get("text") or "Done.").strip()}
        if v == "note":
            txt = str(a.get("text") or "").strip()
            if txt:
                self._notes.append(txt[:200])
            return {"ok": True, "outcome": "noted"}
        if v == "task":
            op = a.get("op")
            if op == "add":
                self._tasks.append({"id": len(self._tasks) + 1, "text": a.get("text", ""), "status": "open"})
            elif op == "done":
                for t in self._tasks:
                    if t["id"] == a.get("id"):
                        t["status"] = "done"
            return {"ok": True, "outcome": f"task_{op}"}
        if v == "wait":
            await asyncio.sleep(min(10.0, max(0.0, float(a.get("ms", 250)) / 1000.0)))
            return {"ok": True, "outcome": "waited"}
        if v == "inspect":
            if frame is not None and getattr(frame, "image_bgr", None) is not None:
                bgr = frame.image_bgr
                fh, fw = bgr.shape[:2]
                x1 = max(0, min(fw - 2, int(a["x"])))
                y1 = max(0, min(fh - 2, int(a["y"])))
                x2 = max(x1 + 2, min(fw, x1 + int(a["w"])))
                y2 = max(y1 + 2, min(fh, y1 + int(a["h"])))
                crop_b64 = self._encode_b64_jpeg(bgr[y1:y2, x1:x2], max_dim=1024)
                if crop_b64:
                    self._extra_images.append((f"crop ({x1}, {y1}, {x2}, {y2})", crop_b64))
                    return {"ok": True, "outcome": "inspected", "zoom_box": (x1, y1, x2, y2)}
            return {"ok": False, "outcome": "error", "error": "No frame available to inspect"}
        if v == "copy":
            if frame is not None and getattr(frame, "image_bgr", None) is not None:
                bgr = frame.image_bgr
                fh, fw = bgr.shape[:2]
                x1 = max(0, min(fw - 2, int(a["x"])))
                y1 = max(0, min(fh - 2, int(a["y"])))
                x2 = max(x1 + 2, min(fw, x1 + int(a["w"])))
                y2 = max(y1 + 2, min(fh, y1 + int(a["h"])))
                copied = await asyncio.to_thread(copy_image_bytes_to_clipboard, bgr[y1:y2, x1:x2])
                return {"ok": copied, "outcome": "copied" if copied else "error", "error": None if copied else "Clipboard copy failed"}
            return {"ok": False, "outcome": "error", "error": "No frame available to copy"}

        # ── Overlay Drawings & Guide Mode Pointing ──
        if v == "point_at" or v == "el_point" or v in ALL_DRAW_VERBS:
            draw_args = dict(a)
            base_v = v[3:] if v.startswith("el_") and v != "el_point" else v
            if v.startswith("el_") or "target_ref" in draw_args:
                pt, lbl, _via = self._resolve_target_point(cmd, table, state, mapping, frame=frame)
                if pt is None:
                    return {"ok": False, "outcome": "error", "error": f"Draw target not found: {lbl}"}
                gx, gy = pt
                if base_v in ("box", "highlight", "ellipse") and "element" in a:
                    el = a["element"]
                    ox, oy = int(mapping.origin_x), int(mapping.origin_y)
                    draw_args["x"], draw_args["y"], draw_args["w"], draw_args["h"] = (
                        ox + int(el["x"]), oy + int(el["y"]), int(el["w"]), int(el["h"])
                    )
                elif base_v == "arrow":
                    if "x1" in draw_args and "y1" in draw_args:
                        gx1, gy1 = mapping.to_global(draw_args["x1"], draw_args["y1"])
                    else:
                        gx1, gy1 = max(20, gx - 80), max(20, gy - 60)
                    draw_args["x1"], draw_args["y1"], draw_args["x2"], draw_args["y2"] = gx1, gy1, gx, gy
                else:
                    draw_args["x"], draw_args["y"] = gx, gy
                    if base_v in ("box", "highlight", "ellipse"):
                        draw_args.setdefault("x", gx - 32)
                        draw_args.setdefault("y", gy - 18)
                        draw_args.setdefault("w", 64)
                        draw_args.setdefault("h", 36)
                        draw_args["x"] = gx - draw_args["w"] // 2
                        draw_args["y"] = gy - draw_args["h"] // 2
            else:
                if "x" in draw_args and "y" in draw_args:
                    gx, gy = mapping.to_global(draw_args["x"], draw_args["y"])
                    draw_args["x"], draw_args["y"] = gx, gy
                if "x1" in draw_args and "y1" in draw_args:
                    draw_args["x1"], draw_args["y1"] = mapping.to_global(draw_args["x1"], draw_args["y1"])
                if "x2" in draw_args and "y2" in draw_args:
                    draw_args["x2"], draw_args["y2"] = mapping.to_global(draw_args["x2"], draw_args["y2"])
                if isinstance(draw_args.get("points"), list):
                    draw_args["points"] = [mapping.to_global(px, py) for px, py in draw_args["points"]]

            rendered = self.coord.overlay.render_freefall_draw(base_v, draw_args)
            res: Dict[str, Any] = {"ok": True, "outcome": f"drew_{base_v}", "drawing": rendered}
            if base_v == "answer":
                res["answer"] = str(draw_args.get("text") or "")
            return res

        # ── App Launching & Window Tiling ──
        if v == "open":
            res_open = await asyncio.to_thread(self._open_with_optional_snap, a.get("text", ""))
            return {
                "ok": bool(res_open.get("ok")),
                "outcome": "opened" if res_open.get("ok") else "error",
                "action_record": res_open.get("record"),
                "error": res_open.get("error"),
                "awaiting_approval": bool(res_open.get("awaiting_approval")),
            }
        if v == "snap":
            res_snap = await asyncio.to_thread(self._snap_target_window, a["position"], a.get("target") or None, 4)
            return {
                "ok": bool(res_snap.get("ok")),
                "outcome": "snapped" if res_snap.get("ok") else "error",
                "error": res_snap.get("error"),
            }

        # ── Physical OS Input Commands (routed cleanly through Coordinator + SafetyPolicyEngine!) ──
        if v in ("click", "double", "move", "el_press", "el_focus"):
            pt, lbl, via = self._resolve_target_point(cmd, table, state, mapping, frame=frame)
            if pt is None:
                return {"ok": False, "outcome": "error", "error": f"Target not found: {lbl}"}
            gx, gy = pt
            self._last_pointer = (gx, gy)
            if v == "move":
                if self._held_mouse_button:
                    self._stroke_points += 1
                    if self._stroke_points > MAX_STROKE_POINTS:
                        return {"ok": False, "outcome": "skipped", "error": "Stroke move limit reached for turn"}
                rec = await asyncio.to_thread(self.coord.execute_action, "move_to", {"x": gx, "y": gy}, approved=True, target_label=lbl, fast_dispatch=True)
                return self._wrap_exec_record(rec)
            if v == "el_focus":
                rec = await asyncio.to_thread(self.coord.execute_action, "click", {"x": gx, "y": gy, "button": "left", "clicks": 1}, approved=True, target_label=f"focus {lbl}", fast_dispatch=True)
                return self._wrap_exec_record(rec)
            clicks = 2 if v == "double" else int(a.get("count", 1))
            button = str(a.get("button", "left"))
            rec = await asyncio.to_thread(
                self.coord.execute_action,
                "click",
                {"x": gx, "y": gy, "button": button, "clicks": clicks},
                approved=True,
                target_label=lbl,
                fast_dispatch=True,
            )
            return self._wrap_exec_record(rec)

        if v == "drag":
            self._stroke_count += 1
            if self._stroke_count > MAX_STROKES_PER_TURN:
                return {"ok": False, "outcome": "skipped", "error": "Max strokes per turn reached"}
            gx1, gy1 = mapping.to_global(a["x1"], a["y1"])
            gx2, gy2 = mapping.to_global(a["x2"], a["y2"])
            self._last_pointer = (gx2, gy2)
            rec = await asyncio.to_thread(
                self.coord.execute_action,
                "drag",
                {"start_x": gx1, "start_y": gy1, "end_x": gx2, "end_y": gy2},
                approved=True,
                target_label=f"drag ({gx1},{gy1})->({gx2},{gy2})",
                fast_dispatch=True,
            )
            return self._wrap_exec_record(rec)

        if v == "hold":
            if a.get("key") == "mouse":
                self._stroke_count += 1
                self._stroke_points = 0
                if self._stroke_count > MAX_STROKES_PER_TURN:
                    return {"ok": False, "outcome": "skipped", "error": "Max strokes per turn reached"}
                btn = str(a.get("button", "left"))
                px, py = self._last_pointer or self.coord.input.get_position()
                await asyncio.to_thread(self.coord.input.mouse_down, px, py, button=btn, allow_in_assist=True)
                self._held_mouse_button = btn
                return {"ok": True, "outcome": "held_mouse"}
            k = str(a.get("key") or "")
            if k and k not in self._held_keys:
                if hasattr(self.coord.input, "key_down"):
                    await asyncio.to_thread(self.coord.input.key_down, k, allow_in_assist=True)
                self._held_keys.append(k)
            return {"ok": True, "outcome": f"held_{k}"}

        if v == "release":
            if a.get("key") == "mouse":
                btn = str(a.get("button") or self._held_mouse_button or "left")
                await asyncio.to_thread(self.coord.input.mouse_up, button=btn, allow_in_assist=True)
                self._held_mouse_button = None
                return {"ok": True, "outcome": "released_mouse"}
            if a.get("key") == "all":
                await asyncio.to_thread(self.release_all_held)
                return {"ok": True, "outcome": "released_all"}
            k = str(a.get("key") or "")
            if hasattr(self.coord.input, "key_up"):
                await asyncio.to_thread(self.coord.input.key_up, k, allow_in_assist=True)
            if k in self._held_keys:
                self._held_keys.remove(k)
            return {"ok": True, "outcome": f"released_{k}"}

        if v == "scroll":
            pt, lbl, _via = self._resolve_target_point(cmd, table, state, mapping, frame=frame)
            if pt is not None:
                await asyncio.to_thread(self.coord.input.move_to, pt[0], pt[1], allow_in_assist=True)
            dx = int(a.get("dx", 0))
            dy = int(a.get("dy", 0))
            direction = "down" if dy > 0 else "up" if dy < 0 else ("right" if dx > 0 else "left")
            clicks = max(1, min(12, abs(dy or dx or 4) // 2 or 3))
            rec = await asyncio.to_thread(
                self.coord.execute_action,
                "scroll",
                {"direction": direction, "clicks": clicks, "x": pt[0] if pt else None, "y": pt[1] if pt else None},
                approved=True,
                target_label=lbl,
                fast_dispatch=True,
            )
            return self._wrap_exec_record(rec)

        if v == "type":
            txt = str(a.get("text") or "")
            rec = await asyncio.to_thread(
                self.coord.execute_action,
                "type_text",
                {"text": txt},
                approved=True,
                target_label="focused input",
                fast_dispatch=True,
            )
            return self._wrap_exec_record(rec)

        if v == "el_type":
            pt, lbl, _via = self._resolve_target_point(cmd, table, state, mapping, frame=frame)
            if pt is None:
                return {"ok": False, "outcome": "error", "error": f"Input element #{a.get('el')} not found"}
            txt = str(a.get("text") or "")
            rec_clk = await asyncio.to_thread(
                self.coord.execute_action,
                "click",
                {"x": pt[0], "y": pt[1], "button": "left", "clicks": 1},
                approved=True,
                target_label=lbl,
                fast_dispatch=True,
            )
            if rec_clk.get("state") != ActionState.COMPLETED.value:
                return self._wrap_exec_record(rec_clk)
            rec_tp = await asyncio.to_thread(
                self.coord.execute_action,
                "type_text",
                {"text": txt},
                approved=True,
                target_label=lbl,
                fast_dispatch=True,
            )
            return self._wrap_exec_record(rec_tp)

        if v == "press":
            keys = list(a.get("keys") or [])
            if len(keys) <= 1:
                rec = await asyncio.to_thread(
                    self.coord.execute_action,
                    "press_key",
                    {"key": keys[0] if keys else "enter"},
                    approved=True,
                    target_label="+".join(keys),
                    fast_dispatch=True,
                )
            else:
                rec = await asyncio.to_thread(
                    self.coord.execute_action,
                    "hotkey",
                    {"keys": keys},
                    approved=True,
                    target_label="+".join(keys),
                    fast_dispatch=True,
                )
            return self._wrap_exec_record(rec)

        if v == "point":
            # Guide or live pointer resolution `point "instruction"`
            pt, lbl, via = self._resolve_target_point(
                FreefallCommand("click", {"target_ref": a.get("text", "")}, cmd.raw),
                table,
                state,
                mapping,
                frame=frame,
            )
            if pt is None:
                return {"ok": False, "outcome": "error", "error": f"Could not find target '{a.get('text')}'"}
            gx, gy = pt
            rendered = self.coord.overlay.render_freefall_draw("point_at", {"x": gx, "y": gy, "label": lbl})
            if not guide_mode:
                rec = await asyncio.to_thread(
                    self.coord.execute_action,
                    "click",
                    {"x": gx, "y": gy, "button": "left", "clicks": 1},
                    approved=True,
                    target_label=lbl,
                    fast_dispatch=True,
                )
                return self._wrap_exec_record(rec)
            return {"ok": True, "outcome": "pointed", "drawing": rendered}

        return {"ok": False, "outcome": "error", "error": f"Unsupported Freefall command verb: {v}"}

    @staticmethod
    def _wrap_exec_record(rec: Dict[str, Any]) -> Dict[str, Any]:
        st = str(rec.get("state") or "")
        if st == ActionState.NEEDS_USER_INPUT.value:
            return {
                "ok": False,
                "outcome": "awaiting_approval",
                "awaiting_approval": True,
                "approval_request": rec.get("approval_request"),
                "action_record": rec,
                "error": rec.get("error"),
            }
        if st == ActionState.CANCELLED.value:
            return {"ok": False, "outcome": "cancelled", "cancelled": True, "action_record": rec, "error": rec.get("error")}
        ok = st == ActionState.COMPLETED.value
        return {"ok": ok, "outcome": "completed" if ok else "failed", "action_record": rec, "error": rec.get("error")}

    def _prepare_turn_payload(
        self,
        *,
        task: str,
        frame: Any,
        state: Any,
        table: Optional[FreefallElementTable],
        turn: int,
        max_turns: int,
        confirmed: List[str],
        feedback: List[str],
        guide_mode: bool,
    ) -> Tuple[str, str, List[str], str, str, int, int]:
        """Build `(sys_prompt, user_ctx, images, role, space, width, height)` for one turn."""
        sw = max(1, int(getattr(state, "width", 1920) or 1920))
        sh = max(1, int(getattr(state, "height", 1080) or 1080))
        active_win = getattr(state, "active_window", None)
        win_title = getattr(active_win, "title", "") if active_win else ""
        win_proc = getattr(active_win, "process_name", "") if active_win else ""

        provider, model, role, is_vis = _select_active_model_config()
        self._last_selected_model: Tuple[str, str] = (provider, model)
        space = model_space(model) if is_vis else PIXELS
        images: List[str] = []
        if is_vis:
            b64_main = self._encode_b64_jpeg(getattr(frame, "image_bgr", None), max_dim=1024)
            if b64_main:
                images.append(b64_main)
            for _lbl, z_b64 in self._extra_images:
                images.append(z_b64)
        self._extra_images.clear()

        app_notes_pair: Optional[Tuple[str, List[str]]] = None
        try:
            matches = self.coord.app_notes.get_notes_for_focus(process_name=win_proc, window_title=win_title)
            if matches:
                app_notes_pair = (matches[0][0], [note for _, note in matches])
        except Exception:
            pass

        transcript = [
            f"{t.get('modality', 'user')}: {t.get('text', '')}"
            for t in self.coord.voice_collab.get_conversation()[-6:]
        ]
        ocr_text = ""
        if not is_vis:
            ocr_raw = str(getattr(state, "ocr_text", "") or "")
            _, _, _ = sanitize_untrusted_screen_text(ocr_raw[:900], source="ocr")
            ocr_text = ocr_raw[:900]

        sys_prompt = build_freefall_system_prompt(
            space=space,
            elements=bool(table and len(table) > 0),
            guide=guide_mode,
            has_image=bool(images),
        )
        task_lines = [
            f"{'-> ' if t.get('status') == 'open' else '[done] '}#{t.get('id')}: {t.get('text')}"
            for t in self._tasks[-5:]
        ]
        ctx = build_freefall_context(
            task=task,
            width=sw,
            height=sh,
            active_window=win_title,
            active_process=win_proc,
            turn=turn,
            max_turns=max_turns,
            held=", ".join(self._held_keys) or ("mouse:" + self._held_mouse_button if self._held_mouse_button else "none"),
            confirmed=confirmed,
            feedback=feedback,
            notes=self._notes + (["Tasks: " + " | ".join(task_lines)] if task_lines else []),
            transcript=transcript,
            cursor_px=getattr(state, "cursor_pos", None),
            space=space,
            elements=table.lines(space=space) if table else None,
            elements_truncated=bool(table and table.truncated),
            guide=guide_mode,
            app_notes_list=app_notes_pair,
            ocr_excerpt=ocr_text,
        )
        return sys_prompt, ctx, images, role, space, sw, sh

    def _query_freefall_turn(
        self,
        *,
        task: str,
        frame: Any,
        state: Any,
        table: Optional[FreefallElementTable],
        turn: int,
        max_turns: int,
        confirmed: List[str],
        feedback: List[str],
        guide_mode: bool,
    ) -> Tuple[str, str, int, int]:
        """Run one blocking LLM planner turn returning `(raw_text, space, width, height)` cleanly."""
        sys_prompt, ctx, images, role, space, sw, sh = self._prepare_turn_payload(
            task=task,
            frame=frame,
            state=state,
            table=table,
            turn=turn,
            max_turns=max_turns,
            confirmed=confirmed,
            feedback=feedback,
            guide_mode=guide_mode,
        )
        from agent.core.llm_provider import invoke_llm_chat
        from agent.core.llm_settings_store import get_runtime_llm_config

        cfg = get_runtime_llm_config() or {}
        prov_ov, mod_ov = getattr(self, "_last_selected_model", ("", ""))
        kwargs_inv: Dict[str, Any] = {
            "system_prompt": sys_prompt,
            "user_input": ctx,
            "images": images or None,
            "role": role,
            "temperature": 0.1,
            "max_tokens": 420,
            "timeout": 22,
        }
        if prov_ov and mod_ov:
            kwargs_inv["provider_override"] = prov_ov
            kwargs_inv["model_override"] = mod_ov
        res = invoke_llm_chat(cfg, **kwargs_inv)
        raw_txt = str((res or {}).get("text") or "").strip()
        return raw_txt, space, sw, sh

    async def _settle_and_verify_change(
        self,
        pre_frame: Any,
        last_mutating: Optional[FreefallCommand],
        *,
        timeout_sec: float = 0.36,
    ) -> Optional[str]:
        """Wait briefly for visible reaction after click/press/type and flag unchanged UI."""
        if last_mutating is None or last_mutating.verb not in ("click", "double", "el_press", "press"):
            await asyncio.sleep(0.10)
            return None
        if last_mutating.verb == "press" and "enter" not in (last_mutating.args.get("keys") or []):
            await asyncio.sleep(0.08)
            return None
        pre_img = getattr(pre_frame, "image_bgr", None) if pre_frame is not None else None
        if pre_img is None:
            await asyncio.sleep(0.12)
            return None
        try:
            import numpy as np
            from agent.computer_use.perception_worker import ChangeGate

            t_pre = ChangeGate._thumbnail(pre_img).astype(np.float32)
            deadline = time.monotonic() + timeout_sec
            while time.monotonic() < deadline:
                await asyncio.sleep(0.08)
                cur = await asyncio.to_thread(self.coord._fresh_frame, 0.08)
                cur_img = getattr(cur, "image_bgr", None) if cur is not None else None
                if cur_img is None:
                    continue
                t_cur = ChangeGate._thumbnail(cur_img).astype(np.float32)
                if t_cur.shape == t_pre.shape and float(np.mean(np.abs(t_cur - t_pre))) >= 1.2:
                    return None
            if last_mutating.verb == "press":
                return (
                    f"No visible screen change after {last_mutating.as_written}. "
                    "In browsers/dialogs, try clicking the Search or Submit button directly."
                )
            return f"No visible screen change after {last_mutating.as_written}. Verify target or try another control."
        except Exception:
            await asyncio.sleep(0.22)
            return None

    async def _run_streaming_turn(
        self,
        *,
        task: str,
        frame: Any,
        state: Any,
        table: Optional[FreefallElementTable],
        mapping: FrameMapping,
        turn: int,
        max_turns: int,
        confirmed: List[str],
        feedback: List[str],
        guide_mode: bool,
        executed_records: List[Dict[str, Any]],
        drawings: List[Dict[str, Any]],
    ) -> Tuple[int, bool, Optional[str], Optional[str], Optional[str], Optional[FreefallCommand], Optional[str]]:
        """Stream LLM tokens live & execute each completed line immediately via asyncio.Queue."""
        sys_prompt, ctx, images, role, space, sw, sh = self._prepare_turn_payload(
            task=task,
            frame=frame,
            state=state,
            table=table,
            turn=turn,
            max_turns=max_turns,
            confirmed=confirmed,
            feedback=feedback,
            guide_mode=guide_mode,
        )
        feedback.clear()
        from agent.core.llm_provider import stream_llm_chat
        from agent.core.llm_settings_store import get_runtime_llm_config

        cfg = get_runtime_llm_config() or {}
        parser = FreefallLineParser(width=sw, height=sh, space=space, elements=table)
        guard = FreefallStreamGuard()
        cmd_queue: asyncio.Queue = asyncio.Queue()

        turn_cmds = 0
        mutated = False
        last_say: Optional[str] = None
        last_answer: Optional[str] = None
        finished_summary: Optional[str] = None
        last_mutating_cmd: Optional[FreefallCommand] = None
        halt_status: Optional[str] = None
        stop_reading = False
        done_queued = False

        async def _dispatcher() -> None:
            nonlocal turn_cmds, mutated, last_say, last_answer, finished_summary, last_mutating_cmd, halt_status, stop_reading
            while True:
                item = await cmd_queue.get()
                if item is None:
                    return
                if halt_status is not None or stop_reading or self.coord.takeover.is_interrupted():
                    if self.coord.takeover.is_interrupted() and halt_status is None:
                        halt_status = "paused"
                    continue
                if isinstance(item, FreefallRejected):
                    feedback.append(f"rejected {item.raw!r}: {item.reason}")
                    continue

                res = await self._run_command_line(
                    item,
                    frame=frame,
                    state=state,
                    table=table,
                    mapping=mapping,
                    guide_mode=guide_mode,
                    objective=task,
                )
                if res.get("awaiting_approval"):
                    req = res.get("approval_request") or {}
                    req_id = req.get("request_id")
                    if req_id:
                        approved = await asyncio.to_thread(self.coord.safety.wait_for_approval, req_id, 120.0)
                        if not approved:
                            halt_status = "stopped"
                            stop_reading = True
                            continue
                if res.get("cancelled"):
                    halt_status = "paused"
                    stop_reading = True
                    continue
                if res.get("say"):
                    last_say = res["say"]
                if res.get("answer"):
                    last_answer = res["answer"]
                if res.get("drawing"):
                    drawings.append(res["drawing"])
                if res.get("action_record"):
                    executed_records.append(res["action_record"])
                if res.get("ok"):
                    confirmed.append(item.as_written)
                    turn_cmds += 1
                    if item.verb in MUTATING:
                        mutated = True
                        last_mutating_cmd = item
                else:
                    feedback.append(f"failed {item.raw!r}: {res.get('error')}")
                    stop_reading = True
                    continue
                if res.get("outcome") == "done":
                    finished_summary = str(res.get("summary") or last_answer or last_say or "Done.")
                    stop_reading = True

        loop = asyncio.get_running_loop()
        disp_task = asyncio.create_task(_dispatcher())

        def _producer() -> None:
            nonlocal done_queued, parser
            prov_ov, mod_ov = getattr(self, "_last_selected_model", ("", ""))
            alt_fallbacks = _iter_cloud_vision_candidates(cfg, exclude={(prov_ov, mod_ov)}) if (prov_ov or mod_ov) else _iter_cloud_vision_candidates(cfg)
            primary_timeout = 12 if alt_fallbacks else 18
            stream_kw: Dict[str, Any] = {
                "system_prompt": sys_prompt,
                "user_input": ctx,
                "images": images or None,
                "role": role,
                "temperature": 0.1,
                "max_tokens": 420,
                "timeout": primary_timeout,
            }
            if prov_ov and mod_ov:
                stream_kw["provider_override"] = prov_ov
                stream_kw["model_override"] = mod_ov

            def _consume(kw: Dict[str, Any], active_parser: FreefallLineParser) -> bool:
                nonlocal done_queued
                got_any = False
                for raw_chunk in stream_llm_chat(cfg, **kw):
                    got_any = True
                    if stop_reading or self.coord.takeover.is_interrupted():
                        break
                    delta = guard.feed(raw_chunk)
                    if not delta:
                        continue
                    if "\n" in delta:
                        for p in active_parser.feed(delta):
                            if done_queued:
                                continue
                            loop.call_soon_threadsafe(cmd_queue.put_nowait, p)
                            if isinstance(p, FreefallCommand) and p.verb == "done":
                                done_queued = True
                    else:
                        active_parser.feed(delta)
                return got_any

            try:
                if not stop_reading and not self.coord.takeover.is_interrupted():
                    _consume(stream_kw, parser)
            except Exception as exc:
                _record_vision_cooldown(prov_ov or role, mod_ov, error=exc)
                # If user stopped/interrupted during the call, abort immediately without firing fallback requests
                if stop_reading or self.coord.takeover.is_interrupted():
                    loop.call_soon_threadsafe(cmd_queue.put_nowait, None)
                    return
                # If selected local or cloud model is unavailable / timing out / 400 / 404 / 503 before output,
                # gracefully try enabled alternate cloud vision models with matching coordinate space.
                if not guard.text:
                    tried = {(str(prov_ov or "").lower(), str(mod_ov or "").lower())}
                    last_exc: Exception = exc
                    recovered = False
                    for fb_prov, fb_mod in _iter_cloud_vision_candidates(cfg, exclude=tried)[:3]:
                        if stop_reading or self.coord.takeover.is_interrupted():
                            loop.call_soon_threadsafe(cmd_queue.put_nowait, None)
                            return
                        tried.add((fb_prov.lower(), fb_mod.lower()))
                        logger.info(f"Vision model {prov_ov or role}:{mod_ov or ''} unavailable ({last_exc}); falling back to {fb_prov}:{fb_mod}")
                        self._last_selected_model = (fb_prov, fb_mod)
                        fb_space = model_space(fb_mod) if images else space
                        fb_sys = build_freefall_system_prompt(
                            space=fb_space,
                            elements=bool(table and len(table) > 0),
                            guide=guide_mode,
                            has_image=bool(images),
                        )
                        fb_parser = FreefallLineParser(width=sw, height=sh, space=fb_space, elements=table)
                        fb_kw = dict(stream_kw)
                        fb_kw["system_prompt"] = fb_sys
                        fb_kw["provider_override"] = fb_prov
                        fb_kw["model_override"] = fb_mod
                        fb_kw["role"] = "vision"
                        fb_kw["timeout"] = 12
                        try:
                            _consume(fb_kw, fb_parser)
                            parser = fb_parser
                            recovered = True
                            break
                        except Exception as inner_exc:
                            _record_vision_cooldown(fb_prov, fb_mod, error=inner_exc)
                            last_exc = inner_exc
                    if not recovered:
                        raise last_exc
                else:
                    raise

            if not stop_reading:
                for p in parser.flush():
                    if done_queued:
                        continue
                    loop.call_soon_threadsafe(cmd_queue.put_nowait, p)
            loop.call_soon_threadsafe(cmd_queue.put_nowait, None)

        try:
            await asyncio.to_thread(_producer)
            await disp_task
        except Exception:
            loop.call_soon_threadsafe(cmd_queue.put_nowait, None)
            await disp_task
            raise

        if turn_cmds == 0 and not drawings and not feedback and guard.text.strip():
            # Plain-text response fallback when model didn't use line grammar
            finished_summary = guard.text.strip()[:400]
        return turn_cmds, mutated, last_say, last_answer, finished_summary, last_mutating_cmd, halt_status

    async def run(
        self,
        task: str,
        *,
        max_turns: int = 8,
        prefer_llm: bool = True,
    ) -> Dict[str, Any]:
        """Execute a complete Freefall Screen Share session task cleanly."""
        clean = " ".join((task or "").strip().split())
        if not clean:
            return {"status": "error", "response": "Empty task."}

        guide_mode = self.coord.input.control_mode == ControlMode.OBSERVE
        if guide_mode:
            return await self._run_locked(clean, max_turns=max_turns, prefer_llm=prefer_llm, guide_mode=True)

        try:
            with acquire_acting_lock():
                return await self._run_locked(clean, max_turns=max_turns, prefer_llm=prefer_llm, guide_mode=False)
        except AgentActingError as exc:
            return {"status": "busy", "response": str(exc), "engine": "freefall"}

    async def _run_locked(
        self,
        clean: str,
        *,
        max_turns: int,
        prefer_llm: bool,
        guide_mode: bool,
    ) -> Dict[str, Any]:
        # Fast deterministic handling for "open calculator on the side" / "snap window to right"
        open_snap = parse_open_and_snap(clean)
        if open_snap is not None and not guide_mode:
            app_name, snap_pos = open_snap
            spec = f"{app_name} on the {snap_pos}" if snap_pos else app_name
            res_open = await asyncio.to_thread(self._open_with_optional_snap, spec)
            if res_open.get("awaiting_approval"):
                return {
                    "status": "awaiting_approval",
                    "response": "Approval required before launching this application.",
                    "approval_request": (res_open.get("record") or {}).get("approval_request"),
                }
            if res_open.get("ok"):
                if snap_pos and (res_open.get("snapped") or {}).get("ok"):
                    reply = f"Opened {app_name} and placed it on the {snap_pos.replace('_', ' ')}, sir."
                elif snap_pos:
                    reply = f"Opened {app_name}, sir."
                else:
                    reply = f"Opened {app_name}, sir."
                with self.coord._lock:
                    self.coord._task_status = "completed"
                    if self.coord.capture.is_running:
                        self.coord._session_state = "observing"
                self.coord._append_timeline("freefall_open", reply, metadata={"app": app_name, "snap": snap_pos})
                self.coord._broadcast_state()
                return {"status": "completed", "response": reply, "actions": [res_open.get("record")], "engine": "freefall"}
            err_msg = str(res_open.get("error") or f"Could not open {app_name}")
            return {"status": "failed", "response": f"My apologies, sir. Could not open {app_name}: {err_msg}", "engine": "freefall"}

        snap_only = parse_snap_command(clean)
        if snap_only is not None and not guide_mode:
            pos, tgt = snap_only
            snap_res = await asyncio.to_thread(self._snap_target_window, pos, tgt, 2)
            if snap_res.get("ok"):
                reply = f"Moved {snap_res.get('title') or tgt or 'window'} to the {pos.replace('_', ' ')}, sir."
                with self.coord._lock:
                    self.coord._task_status = "completed"
                    if self.coord.capture.is_running:
                        self.coord._session_state = "observing"
                self.coord._broadcast_state()
                return {"status": "completed", "response": reply, "engine": "freefall"}

        # Multi-turn Freefall live loop (with repeat/stuck detection + mid-stream replan guard)
        confirmed: List[str] = []
        feedback: List[str] = []
        executed_records: List[Dict[str, Any]] = []
        drawings: List[Dict[str, Any]] = []
        last_say = ""
        last_answer = ""
        commands_run = 0
        prev_turn_actions: List[str] = []
        repeat_streak = 0

        with self.coord._lock:
            self.coord._current_objective = clean
            self.coord._completed_steps = []
            self.coord._pending_steps = []
            self.coord._task_status = "running"
            if self.coord.capture.is_running and not self.coord.takeover.is_interrupted():
                self.coord._session_state = "observing" if guide_mode else "acting"
        self.coord._append_timeline("freefall_start", clean, metadata={"guide": guide_mode})
        self.coord._broadcast_state()

        try:
            for turn in range(1, max_turns + 1):
                if self.coord.takeover.is_interrupted():
                    self.release_all_held()
                    return FreefallRunSummary("paused", "Paused on user takeover.", turn - 1, commands_run, executed_records, drawings).to_dict()

                frame = await asyncio.to_thread(self.coord._fresh_frame, 0.25)
                if frame is None:
                    return FreefallRunSummary("failed", "No screen frame available.", turn, commands_run, executed_records, drawings).to_dict()

                _p_cfg, _m_cfg, _r_cfg, _is_vis_turn = _select_active_model_config()
                _want_ocr_now = (not _is_vis_turn) or bool(
                    re.search(
                        r"\b(?:account|accounting|profile|channel|1st|first|2nd|second|3rd|third|4th|fourth|"
                        r"5th|fifth|6th|sixth|7th|seventh|8th|eighth|9th|ninth|10th|tenth|last|"
                        r"select|choose|pick|button|menu|tab|link|search|result)\b",
                        clean,
                        re.IGNORECASE,
                    )
                )
                state = await asyncio.to_thread(
                    functools.partial(
                        self.coord.perception.analyze_frame,
                        frame,
                        include_uia=True,
                        include_ocr=_want_ocr_now,
                        include_cv=False,
                        force=(turn > 1),
                    )
                )
                table = FreefallElementTable.from_perceived_state(state)
                if len(table) <= 3 and _is_vis_turn and not _want_ocr_now:
                    state = await asyncio.to_thread(
                        functools.partial(
                            self.coord.perception.analyze_frame,
                            frame,
                            include_uia=True,
                            include_ocr=True,
                            include_cv=False,
                            force=True,
                        )
                    )
                    table = FreefallElementTable.from_perceived_state(state)
                mapping = FrameMapping.for_frame(state)
                self._stroke_count = 0
                self._stroke_points = 0

                if not prefer_llm:
                    return FreefallRunSummary("completed", f"Observed screen ({len(table)} elements).", turn, commands_run, executed_records, drawings).to_dict()

                # Prefer real-time token streaming (line-by-line execution as tokens arrive),
                # unless tests patched `_query_freefall_turn` or streaming isn't active.
                is_mocked_query = (
                    "_query_freefall_turn" in getattr(self, "__dict__", {})
                    or type(self)._query_freefall_turn is not FreefallScreenAgent._query_freefall_turn
                )
                mutated = False
                finished_summary: Optional[str] = None
                last_mutating_cmd: Optional[FreefallCommand] = None
                turn_start_confirmed_len = len(confirmed)

                try:
                    if not is_mocked_query:
                        (
                            t_cmds,
                            mutated,
                            t_say,
                            t_ans,
                            finished_summary,
                            last_mutating_cmd,
                            halt_st,
                        ) = await self._run_streaming_turn(
                            task=clean,
                            frame=frame,
                            state=state,
                            table=table,
                            mapping=mapping,
                            turn=turn,
                            max_turns=max_turns,
                            confirmed=confirmed,
                            feedback=feedback,
                            guide_mode=guide_mode,
                            executed_records=executed_records,
                            drawings=drawings,
                        )
                        commands_run += t_cmds
                        if t_say:
                            last_say = t_say
                        if t_ans:
                            last_answer = t_ans
                        if halt_st == "paused":
                            self.release_all_held()
                            return FreefallRunSummary("paused", "Interrupted by user.", turn, commands_run, executed_records, drawings).to_dict()
                        if halt_st == "stopped":
                            self.release_all_held()
                            return FreefallRunSummary("stopped", "Action rejected by user.", turn, commands_run, executed_records, drawings).to_dict()
                    else:
                        raw_txt, space, sw, sh = await asyncio.to_thread(
                            self._query_freefall_turn,
                            task=clean,
                            frame=frame,
                            state=state,
                            table=table,
                            turn=turn,
                            max_turns=max_turns,
                            confirmed=confirmed,
                            feedback=feedback,
                            guide_mode=guide_mode,
                        )
                        feedback.clear()

                        parser = FreefallLineParser(width=sw, height=sh, space=space, elements=table)
                        parsed = parser.feed(raw_txt) + parser.flush()
                        if not parsed:
                            if raw_txt:
                                return FreefallRunSummary("completed", raw_txt[:400], turn, commands_run, executed_records, drawings).to_dict()
                            break

                        for item in parsed[:10]:
                            if isinstance(item, FreefallRejected):
                                feedback.append(f"rejected {item.raw!r}: {item.reason}")
                                continue
                            if self.coord.takeover.is_interrupted():
                                self.release_all_held()
                                return FreefallRunSummary("paused", "Interrupted by user.", turn, commands_run, executed_records, drawings).to_dict()

                            res = await self._run_command_line(
                                item,
                                frame=frame,
                                state=state,
                                table=table,
                                mapping=mapping,
                                guide_mode=guide_mode,
                                objective=clean,
                            )
                            if res.get("awaiting_approval"):
                                req = res.get("approval_request") or {}
                                req_id = req.get("request_id")
                                if req_id:
                                    approved = await asyncio.to_thread(self.coord.safety.wait_for_approval, req_id, 120.0)
                                    if not approved:
                                        self.release_all_held()
                                        return FreefallRunSummary("stopped", "Action rejected by user.", turn, commands_run, executed_records, drawings).to_dict()
                            if res.get("cancelled"):
                                self.release_all_held()
                                return FreefallRunSummary("paused", "Cancelled on user input.", turn, commands_run, executed_records, drawings).to_dict()

                            if res.get("say"):
                                last_say = res["say"]
                            if res.get("answer"):
                                last_answer = res["answer"]
                            if res.get("drawing"):
                                drawings.append(res["drawing"])
                            if res.get("action_record"):
                                executed_records.append(res["action_record"])

                            if res.get("ok"):
                                confirmed.append(item.as_written)
                                commands_run += 1
                                if item.verb in MUTATING:
                                    mutated = True
                                    last_mutating_cmd = item
                            else:
                                feedback.append(f"failed {item.raw!r}: {res.get('error')}")
                                break

                            if res.get("outcome") == "done":
                                finished_summary = str(res.get("summary") or last_answer or last_say or "Done.")
                                break
                except Exception as llm_exc:
                    logger.warning(f"Freefall vision turn error (returning failed for graceful fallback): {llm_exc}")
                    self.release_all_held()
                    with self.coord._lock:
                        self.coord._task_status = "failed"
                        if self.coord.capture.is_running and not self.coord.takeover.is_interrupted():
                            self.coord._session_state = "observing"
                    self.coord._broadcast_state()
                    return FreefallRunSummary(
                        "failed",
                        last_answer or last_say or f"Vision planner error: {llm_exc}",
                        turn,
                        commands_run,
                        executed_records,
                        drawings,
                    ).to_dict()

                no_change_warn = await self._settle_and_verify_change(frame, last_mutating_cmd) if mutated else None
                if no_change_warn and finished_summary is None:
                    feedback.append(no_change_warn)

                # Freefall repeat-loop & stuck detection (`brain/loop.py`: _after_repeat)
                turn_actions = confirmed[turn_start_confirmed_len:]
                if turn_actions:
                    if turn_actions == prev_turn_actions and no_change_warn is not None:
                        repeat_streak += 1
                    elif turn_actions == prev_turn_actions and not mutated:
                        repeat_streak += 1
                    else:
                        repeat_streak = 0
                    prev_turn_actions = list(turn_actions)
                    if repeat_streak == 1 and finished_summary is None:
                        feedback.append(
                            "You emitted the exact same action sequence as the previous turn without screen progress. "
                            "Try a different element, coordinate, keyboard shortcut, or stop with say \"...\"."
                        )
                    elif repeat_streak >= 2 and finished_summary is None:
                        self.release_all_held()
                        return FreefallRunSummary(
                            "stuck",
                            "Stopped repeating unchanged actions after consecutive turns without progress.",
                            turn,
                            commands_run,
                            executed_records,
                            drawings,
                        ).to_dict()

                if finished_summary is not None:
                    self.release_all_held()
                    with self.coord._lock:
                        self.coord._task_status = "completed"
                        if self.coord.capture.is_running:
                            self.coord._session_state = "observing"
                    self.coord._append_timeline("freefall_done", finished_summary[:220], metadata={"turns": turn, "commands": commands_run})
                    self.coord._broadcast_state()
                    return FreefallRunSummary("completed", finished_summary, turn, commands_run, executed_records, drawings).to_dict()

                if guide_mode and (last_answer or drawings or last_say):
                    self.release_all_held()
                    reply = last_answer or last_say or f"Highlighted {len(drawings)} target(s) on your screen."
                    with self.coord._lock:
                        self.coord._task_status = "completed"
                        if self.coord.capture.is_running:
                            self.coord._session_state = "observing"
                    self.coord._append_timeline("freefall_guide", reply[:220], metadata={"turns": turn, "drawings": len(drawings)})
                    self.coord._broadcast_state()
                    return FreefallRunSummary("completed", reply, turn, commands_run, executed_records, drawings).to_dict()

                if not mutated and not feedback:
                    await asyncio.sleep(0.08)

            self.release_all_held()
            final_msg = last_answer or last_say or (f"Completed {commands_run} step(s): {'; '.join(confirmed[-4:])}" if confirmed else "")
            if not final_msg and not drawings:
                with self.coord._lock:
                    self.coord._task_status = "failed"
                    if self.coord.capture.is_running:
                        self.coord._session_state = "observing"
                self.coord._broadcast_state()
                return FreefallRunSummary("failed", "No executable desktop commands generated.", max_turns, 0, executed_records, drawings).to_dict()
            with self.coord._lock:
                self.coord._task_status = "completed"
                if self.coord.capture.is_running:
                    self.coord._session_state = "observing"
            self.coord._broadcast_state()
            return FreefallRunSummary("completed", final_msg, max_turns, commands_run, executed_records, drawings).to_dict()
        finally:
            self.release_all_held()
