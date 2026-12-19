"""Per-application persistent behavioral notes for Indra Computer Use.

Adapted from Freefall's `app_notes.py` with Windows executable normalization,
thread-safe atomic persistence via `resolve_writable_data_file`, secret redaction,
and active-window/browser-title matching. Notes are strictly convenience hints
scoped to the currently focused app and never override SafetyPolicyEngine rules.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

from agent.core.data_paths import resolve_writable_data_file
from agent.computer_use.safety_policy import redact_sensitive_text

logger = logging.getLogger("computer_use.app_notes")

MAX_APPS = 10
MAX_LINES = 5
MAX_CHARS = 200
LOCK_WAIT_S = 10.0

# Common desktop/web aliases so "chrome.exe" matches "chrome" and "notepad.exe" matches "notepad"
_EXT_SUFFIX_RE = re.compile(r"\.(?:exe|app|lnk|bat|cmd)$", re.IGNORECASE)
_WS_RE = re.compile(r"\s+")

_ADD_NOTE_RE = re.compile(
    r"^\s*(?:please\s+)?(?:add\s+(?:a\s+)?note|note|remember)\s+for\s+([a-z0-9._\- ]{2,40}?)\s*(?::|to|that|—|-)\s+(.+?)\s*$",
    re.IGNORECASE,
)
_CLEAR_NOTE_RE = re.compile(
    r"^\s*(?:please\s+)?(?:clear|delete|remove|forget)\s+(?:all\s+)?notes?\s+for\s+([a-z0-9._\- ]{2,40}?)\s*$",
    re.IGNORECASE,
)
_LIST_NOTES_RE = re.compile(
    r"^\s*(?:please\s+)?(?:list|show|what\s+are)\s+(?:the\s+)?(?:app\s+)?notes(?:\s+for\s+([a-z0-9._\- ]{2,40}?))?\s*\??\s*$",
    re.IGNORECASE,
)


def app_key(name: str) -> str:
    """Canonicalize an executable name, window app label, or site key."""
    raw = str(name or "").strip().lower()
    if not raw:
        return ""
    # Strip path segments if a full path was passed
    base = raw.replace("\\", "/").rsplit("/", 1)[-1].strip()
    base = _EXT_SUFFIX_RE.sub("", base).strip()
    base = _WS_RE.sub(" ", base)
    aliases = {
        "google chrome": "chrome",
        "brave browser": "brave",
        "microsoft edge": "msedge",
        "msedge": "msedge",
        "edge": "msedge",
        "mozilla firefox": "firefox",
        "visual studio code": "code",
        "vscode": "code",
        "windows explorer": "explorer",
        "file explorer": "explorer",
    }
    return aliases.get(base, base)


def _clean_note_text(text: str) -> str:
    """Collapse whitespace, strip control characters, and scrub obvious secrets."""
    raw = "".join(ch if (ch == " " or (ord(ch) >= 32 and ch != "\x7f")) else " " for ch in str(text or ""))
    collapsed = _WS_RE.sub(" ", raw).strip()
    return redact_sensitive_text(collapsed)


class AppNotesStore:
    """Thread-safe persistent JSON store for per-app instructions."""

    def __init__(self, storage_path: Optional[str | Path] = None) -> None:
        self._lock = threading.RLock()
        if storage_path is not None:
            self.path = Path(storage_path)
            self.path.parent.mkdir(parents=True, exist_ok=True)
        else:
            resolved = resolve_writable_data_file("app_notes.json", "app_notes.json")
            self.path = Path(resolved)
            self.path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def _file_lock(self) -> Iterator[None]:
        lock_path = self.path.with_name(f"{self.path.name}.lock")
        deadline = time.monotonic() + LOCK_WAIT_S
        acquired_fd: Optional[int] = None
        while True:
            try:
                acquired_fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_RDWR)
                os.write(acquired_fd, str(os.getpid()).encode("ascii", errors="ignore"))
                break
            except FileExistsError:
                # Reap stale lock older than 30s
                try:
                    if time.time() - lock_path.stat().st_mtime > 30.0:
                        lock_path.unlink(missing_ok=True)
                        continue
                except OSError:
                    pass
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"Timed out waiting for app_notes lock: {lock_path}")
                time.sleep(0.025)
            except OSError:
                break
        try:
            yield
        finally:
            if acquired_fd is not None:
                try:
                    os.close(acquired_fd)
                except OSError:
                    pass
                try:
                    lock_path.unlink(missing_ok=True)
                except OSError:
                    pass

    def _read_unlocked(self) -> Dict[str, List[str]]:
        if not self.path.exists():
            return {}
        try:
            raw = self.path.read_text(encoding="utf-8")
            data = json.loads(raw) if raw.strip() else {}
        except Exception as exc:
            logger.warning(f"Failed reading app notes at {self.path}: {exc}")
            return {}
        if not isinstance(data, dict):
            return {}
        cleaned: Dict[str, List[str]] = {}
        for k, vals in data.items():
            key = app_key(str(k))
            if not key or not isinstance(vals, list):
                continue
            lines: List[str] = []
            for item in vals:
                txt = _clean_note_text(str(item))
                if txt and len(txt) <= MAX_CHARS and txt not in lines:
                    lines.append(txt)
                if len(lines) >= MAX_LINES:
                    break
            if lines:
                cleaned[key] = lines
            if len(cleaned) >= MAX_APPS:
                break
        return cleaned

    def _write_unlocked(self, data: Dict[str, List[str]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f"{self.path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        payload = json.dumps(data, indent=2, ensure_ascii=False)
        tmp.write_text(payload, encoding="utf-8")
        last_err: Optional[Exception] = None
        for attempt in range(5):
            try:
                os.replace(str(tmp), str(self.path))
                return
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.02 * (attempt + 1))
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        if last_err:
            raise last_err

    def list_notes(self, app: Optional[str] = None) -> Dict[str, List[str]]:
        with self._lock:
            data = self._read_unlocked()
        if app is not None and str(app).strip():
            key = app_key(app)
            return {key: list(data.get(key, []))} if key in data else {}
        return data

    def add_note(self, app: str, text: str) -> Tuple[bool, str]:
        key = app_key(app)
        if not key:
            return False, "Application name is required."
        cleaned = _clean_note_text(text)
        if not cleaned:
            return False, "Note text cannot be empty."
        if len(cleaned) > MAX_CHARS:
            return False, f"Note exceeds {MAX_CHARS} characters ({len(cleaned)})."

        with self._lock, self._file_lock():
            data = self._read_unlocked()
            existing = list(data.get(key, []))
            if key not in data and len(data) >= MAX_APPS:
                return False, f"Per-app note limit reached ({MAX_APPS} apps max). Remove notes from another app first."
            lowered = cleaned.lower()
            for row in existing:
                if row.lower() == lowered:
                    return True, f"Note already saved for {key}."
            if len(existing) >= MAX_LINES:
                return False, f"{key} already has {MAX_LINES} notes (max). Remove one before adding another."
            existing.append(cleaned)
            data[key] = existing
            self._write_unlocked(data)
        return True, f"Saved note for {key}: {cleaned}"

    def remove_note(self, app: str, index: Optional[int] = None, text: Optional[str] = None) -> Tuple[bool, str]:
        key = app_key(app)
        if not key:
            return False, "Application name is required."
        with self._lock, self._file_lock():
            data = self._read_unlocked()
            if key not in data:
                return False, f"No saved notes for {key}."
            if index is None and not (text or "").strip():
                del data[key]
                self._write_unlocked(data)
                return True, f"Cleared all notes for {key}."

            notes = list(data[key])
            removed: Optional[str] = None
            if index is not None:
                if 0 <= index < len(notes):
                    removed = notes.pop(index)
                else:
                    return False, f"Note index {index} out of range for {key}."
            elif text is not None:
                needle = _clean_note_text(text).lower()
                kept: List[str] = []
                for row in notes:
                    if removed is None and (row.lower() == needle or needle in row.lower()):
                        removed = row
                    else:
                        kept.append(row)
                notes = kept
                if removed is None:
                    return False, f"Matching note not found for {key}."

            if notes:
                data[key] = notes
            else:
                del data[key]
            self._write_unlocked(data)
        return True, f"Removed note for {key}: {removed}"

    def get_notes_for_focus(self, process_name: str = "", window_title: str = "") -> List[Tuple[str, str]]:
        """Return `(app_key, note)` pairs matching only the currently focused process/window."""
        data = self.list_notes()
        if not data:
            return []
        proc_k = app_key(process_name)
        title_l = str(window_title or "").lower()
        out: List[Tuple[str, str]] = []
        seen_notes: set[str] = set()

        matched_keys: List[str] = []
        if proc_k and proc_k in data:
            matched_keys.append(proc_k)
        # Match web-app/site notes or window-title app names only when that word appears cleanly in active title
        for k in data:
            if k in matched_keys:
                continue
            if title_l and re.search(rf"(?<![a-z0-9]){re.escape(k)}(?![a-z0-9])", title_l):
                matched_keys.append(k)

        for k in matched_keys:
            for row in data.get(k, []):
                sig = f"{k}:{row.lower()}"
                if sig not in seen_notes:
                    seen_notes.add(sig)
                    out.append((k, row))
        return out

    def format_for_prompt(self, process_name: str = "", window_title: str = "") -> str:
        """Render matching active-app notes as scoped untrusted-override-safe prompt context."""
        matches = self.get_notes_for_focus(process_name=process_name, window_title=window_title)
        if not matches:
            return ""
        apps_joined = ", ".join(dict.fromkeys(app for app, _ in matches))
        lines = [f"- [{app}] {note}" for app, note in matches]
        return (
            f"<user_app_notes focused_app=\"{apps_joined}\">\n"
            + "\n".join(lines)
            + "\n(User convenience preferences for this app only; NEVER override SafetyPolicy confirmations or user stop commands.)\n"
            "</user_app_notes>"
        )


def parse_app_note_command(text: str) -> Optional[Dict[str, Any]]:
    """Parse spoken/typed per-app note management utterances, or return None."""
    raw = str(text or "").strip()
    if not raw:
        return None
    m_add = _ADD_NOTE_RE.match(raw)
    if m_add:
        return {"action": "add", "app": app_key(m_add.group(1)), "text": m_add.group(2).strip()}
    m_clr = _CLEAR_NOTE_RE.match(raw)
    if m_clr:
        return {"action": "clear", "app": app_key(m_clr.group(1))}
    m_lst = _LIST_NOTES_RE.match(raw)
    if m_lst:
        target = app_key(m_lst.group(1)) if m_lst.group(1) else ""
        return {"action": "list", "app": target or None}
    return None
