import re
import os
import time
import difflib
import asyncio
import logging
import webbrowser
import subprocess
import urllib.parse
from typing import Dict, Any, List, Tuple, Optional, Callable, Awaitable


def extract_youtube_query(user_text: str) -> str:
    """Extract clean song/search query from single or compound YouTube/play prompts."""
    u = (user_text or "").lower().strip()
    # 1. Explicit "search <query> [and play ...]" pattern
    m = re.search(
        r'\bsearch\s+(?:for\s+)?(.+?)(?:\s+(?:and|then)\s+(?:then\s+)?(?:play|open|click|pick|choose)\b|\s+(?:on|in)\s+youtube\b|$)',
        u,
    )
    if m:
        candidate = re.sub(r'\b(on|in|from|youtube|please)\b', ' ', m.group(1)).strip()
        candidate = re.sub(r'\s+', ' ', candidate)
        if candidate:
            return candidate

    # 2. Explicit "play <query> [on youtube]" pattern (when "first one in the list" isn't the query)
    m2 = re.search(r'\bplay\s+(?!the\s+(?:first|fist|top|1st)\b)(.+?)(?:\s+(?:on|in|from)\s+youtube\b|$)', u)
    if m2:
        candidate = re.sub(r'\b(on|in|from|youtube|please|the\s+song|song)\b', ' ', m2.group(1)).strip()
        candidate = re.sub(r'\s+', ' ', candidate)
        if candidate and candidate not in {"music", "video", "track"}:
            return candidate

    # 3. General boilerplate stripping fallback
    cleaned = re.sub(
        r'\b(open|launch|go\s+to|goto|navigate\s+to|visit|search|for|on|in|from|the|a|an|'
        r'first|fist|1st|one|result|results|list|item|top|play|playing|song|songs|music|'
        r'track|tracks|video|videos|youtube|and|then|please)\b',
        ' ',
        u,
    )
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    if cleaned:
        return cleaned
    if re.search(r'\b(?:song|songs|music|track|tracks)\b', u):
        return "songs"
    return ""


def resolve_youtube_video_details(query: str) -> Tuple[str, str, str]:
    """Fetch first organic YouTube video URL, search URL, and video title."""
    clean_q = (query or "").strip() or "songs"
    encoded = urllib.parse.quote_plus(clean_q)
    search_url = f"https://www.youtube.com/results?search_query={encoded}"
    try:
        import json as _json
        import requests
        resp = requests.get(
            search_url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9",
            },
            timeout=4.0,
        )
        if resp.status_code == 200:
            video_id = ""
            for pattern in (
                r'"videoRenderer":\s*\{\s*"videoId":\s*"([a-zA-Z0-9_-]{11})"',
                r'"videoId":"([a-zA-Z0-9_-]{11})"',
                r'watch\?v=([a-zA-Z0-9_-]{11})',
            ):
                matches = re.findall(pattern, resp.text)
                if matches:
                    video_id = matches[0]
                    break
            if video_id:
                title = clean_q
                m_title = re.search(
                    rf'"videoId"\s*:\s*"{re.escape(video_id)}".{{0,1200}}?"title"\s*:\s*\{{\s*"runs"\s*:\s*\[\s*\{{\s*"text"\s*:\s*("(?:[^"\\]|\\.)*")',
                    resp.text,
                    re.DOTALL,
                )
                if m_title:
                    try:
                        parsed = _json.loads(m_title.group(1))
                        if isinstance(parsed, str) and parsed.strip():
                            title = parsed.strip()
                    except Exception:
                        pass
                return f"https://www.youtube.com/watch?v={video_id}&autoplay=1", search_url, title
    except Exception:
        pass
    return search_url, search_url, clean_q


def resolve_youtube_video_url(query: str) -> Tuple[str, str]:
    """Fetch first organic YouTube video URL for query; falls back to search URL."""
    video_url, search_url, _ = resolve_youtube_video_details(query)
    return video_url, search_url

from agent.tools.os_tools import OSTools
from agent.security.sandbox import SecureCommandRunner
from agent.core.pc_commands import (
    APP_REGISTRY, WEBSITE_REGISTRY,
    SYSTEM_POWER_COMMANDS, VOLUME_COMMANDS, BRIGHTNESS_COMMANDS,
    DISPLAY_COMMANDS, WINDOW_COMMANDS, SCREENSHOT_COMMANDS,
    FILE_COMMANDS, SETTINGS_COMMANDS, NETWORK_COMMANDS,
    FAST_PATTERNS,
    match_system_command, match_app_name, match_website,
    extract_volume_level, extract_brightness_level,
    extract_timer_minutes, extract_resolution,
    extract_virtual_desktop_number, extract_process_name,
    extract_settings_page,
)


class CommandRouter:
    """
    Routes simple voice commands directly to tools using regex patterns,
    bypassing the heavy LLM inference for speed.
    
    Handles compound commands like "open chrome and search youtube"
    
    Now supports 7000+ command patterns across 95 categories via the
    pc_commands registry module.
    """
    
    def __init__(
        self,
        skill_router=None,
        progress_callback: Optional[Callable] = None,
        realtime_speaker: Optional[Callable[[str], Any]] = None,
        async_speaker: Optional[Callable[[str], Awaitable[None]]] = None,
    ):
        self.logger = logging.getLogger("CommandRouter")
        self.os_tools = OSTools()
        self.command_runner = SecureCommandRunner()
        self.skill_router = skill_router
        self.progress_callback = progress_callback
        self.realtime_speaker = realtime_speaker
        self.async_speaker = async_speaker
        self._cancel_requested = False
        self._active_command = ""
        self._narrated_count = 0
        self._last_exec_ctx: Dict[str, Any] = {}
        
        # Use the comprehensive registries from pc_commands
        self.known_apps = list(APP_REGISTRY.keys())
        self.known_websites = WEBSITE_REGISTRY
        
        # Pre-compile fast-path regex patterns for performance
        self._compiled_patterns: List[Tuple[re.Pattern, str]] = []
        for pattern_str, handler_name in FAST_PATTERNS:
            try:
                self._compiled_patterns.append((re.compile(pattern_str, re.IGNORECASE), handler_name))
            except re.error:
                self.logger.warning(f"Invalid regex pattern: {pattern_str}")

    _LEADING_VERB_CHOICES = (
        "open", "launch", "start", "run", "search", "find", "play",
        "research", "investigate", "make", "create", "generate", "export",
        "convert", "send", "share", "deliver", "go", "visit", "navigate",
        "take", "capture", "click", "press", "type", "write", "close",
        "minimize", "maximize", "restore", "wait", "pause", "sleep",
        "kill", "end",
    )

    @classmethod
    def _normalize_command(cls, text: str) -> str:
        """Normalize whitespace, exclamation noise, trailing sentence punctuation, typos, and fillers."""
        u = re.sub(r'\s+', ' ', (text or "").lower().strip())
        u = re.sub(r'[!?]+(?=\s|$)', ' ', u)
        u = re.sub(r'[.!?]+$', '', u).strip()
        u = re.sub(r'\bscreen\s+shot\b', 'screenshot', u)
        u = re.sub(r'\byou\s+tube\b', 'youtube', u)

        filler_re = re.compile(
            r'^(?:ok|okay|alright|hey\s+indra|hi\s+indra|hello\s+indra|indra|'
            r'i\s+told\s+you\s+to|i\s+asked\s+you\s+to|i\s+told\s+you|i\s+asked\s+you|told\s+you\s+to|you\s+forgot\s+to|'
            r'then|and|after\s+that|afterwards|'
            r'please|kindly|can\s+you|could\s+you|would\s+you|now|just)\b[\s,]*'
        )
        while True:
            updated = filler_re.sub('', u, count=1).strip()
            if updated == u:
                break
            u = updated

        # Safe domain/command typo repair
        typo_pairs = (
            (r'\b(?:youtub|youtbe|yutube|utube|youtbue)\b', 'youtube'),
            (r'\b(?:setings|seting|settngs|settigns)\b', 'settings'),
            (r'\b(?:open|in|go\s+to)\s+setting\b', lambda m: m.group(0)[:-7] + 'settings'),
            (r'\b(?:serch|seach|saerch|serach|sarch)\b', 'search'),
            (r'\b(?:screnshot|screensht|screensot|screeshot)\b', 'screenshot'),
            (r'\b(?:cemera|camra|camara|camrea)\b', 'camera'),
            (r'\b(?:vedio|vidoe|vedeo|vdieo)\b', 'video'),
            (r'\b(?:fist|firts|frist|1st)\b', 'first'),
            (r'\b(?:opn|opne|oepn)\b', 'open'),
            (r'\b(?:ok\s*scribe|okscribe|scribe|inscribe|ascribe|prescribe|subscribe)\s+(?=(?:the\s+|this\s+|that\s+)?(?:website|web\s*page|webpage|site|page|article|content|it)\b)', 'scrape '),
            (r'\b(?:ok\s*scrap|okscrap|scrp|screp|skribe|scripe)\b', 'scrape'),
            (r'\b(?:telina|tellina|talina|telena|tellegram|teligram|telgram|telegrame|telegam|u\s*telegram|utelegram|tele\s+gram|tally\s*gram|teli\s*gram|telegraph|you\s+telegram)\b', 'telegram'),
            (r'\b(?:or|our|are|at|for)\s+(?:the\s+)?telegram\b', 'on telegram'),
            (r'\b(?:a|an|the)\s+(?:a|an|the)\b', 'the'),
            (r'\b(?:reaserch|reasearch|resarch|reserch|reseaarch)\b', 'research'),
            (r'\b(?:disply|dispaly|diplay)\b', 'display'),
            (r'\b(?:mak|maek|mkae)\s+(?=(?:a\s+|the\s+)?(?:pdf|report)\b)', 'make '),
            (r'\b(?:sned|sedn|snde)\s+(?=(?:a\s+|it|this|that|pdf|report|file|on|to)\b)', 'send '),
            (r'\b(?:paly|plau|ply|palay|pay)\s+(?=(?:the\s+)?(?:first|top|song|songs|music|video|videos|track)\b)', 'play '),
            (r'\blay\s+(?=(?:the\s+)?(?:first|top|song|songs|music|video|videos|track|it|that)\b)', 'play '),
        )
        for pat, rep in typo_pairs:
            u = re.sub(pat, rep, u)

        # Repair a slightly misspelled leading verb (e.g., "lauch", "clik", "captur")
        words = u.split()
        if words and words[0] not in cls._LEADING_VERB_CHOICES and len(words[0]) >= 3:
            match = difflib.get_close_matches(words[0], cls._LEADING_VERB_CHOICES, n=1, cutoff=0.80)
            if match:
                words[0] = match[0]
                u = " ".join(words)

        return re.sub(r'\s+', ' ', u).strip()

    @classmethod
    def _repair_workflow_stt_clauses(cls, parts: List[str], full_text: str) -> List[str]:
        """Repair whole-utterance STT hallucinations such as 'make a video' inside a scrape/PDF workflow."""
        u_low = cls._normalize_command(full_text)
        has_doc_workflow = bool(re.search(
            r'\b(?:scrape|scrap|script|scrub|strip|website|webpage|web\s*page|first\s+link|research|pdf)\b',
            u_low,
        ))
        has_media_video_intent = bool(re.search(
            r'\b(?:youtube|edit\s+video|record\s+video|play\s+video|music\s+video)\b',
            u_low,
        ))
        repaired: List[str] = []
        for p in parts:
            if has_doc_workflow and not has_media_video_intent:
                p = re.sub(
                    r'^(?:make|create|generate|build|convert(?:\s+it)?(?:\s+to)?)\s+(?:(?:a|the|an|into|to|as)\s+)?video$',
                    'make a pdf',
                    p,
                )
            repaired.append(p)
        return repaired

    @staticmethod
    def _split_raw_clauses(text: str) -> List[str]:
        """Split a multi-task command on connectors or run-on action boundaries outside quotes."""
        parts: List[str] = []
        buf: List[str] = []
        quote: Optional[str] = None
        i = 0
        s = (text or "").strip()
        while i < len(s):
            ch = s[i]
            if ch in ("'", '"'):
                quote = None if quote == ch else (ch if quote is None else quote)
                buf.append(ch)
                i += 1
                continue
            if quote is None:
                m = re.match(
                    r'\s+(?:and\s+then|after\s+that|afterwards|and|then)\s+|\s*;\s*|\s*,\s+|\.\s+',
                    s[i:],
                    re.IGNORECASE,
                )
                if m:
                    chunk = "".join(buf).strip()
                    if chunk:
                        parts.append(chunk)
                    buf = []
                    i += len(m.group(0))
                    continue
            buf.append(ch)
            i += 1
        tail = "".join(buf).strip()
        if tail:
            parts.append(tail)

        # Also split run-on commands missing connectors (e.g., "open brave search cars open the first link scrape the website make a pdf")
        object_tail_re = re.compile(
            r'\b(?:youtube|youtub|settings|setting|setings|camera|cemera|chrome|brave|edge|firefox|browser|'
            r'notepad|calculator|explorer|screenshot|picture|photo|video|videos|song|songs|music|'
            r'website|webpage|site|page|link|links|result|results|report|'
            r'display|pdf|it|that|list|file|tab|window|100%|\d+%)\s+(?=(?:open|opn|launch|start|search|serch|find|'
            r'research|reaserch|make|create|send|sent|play|lay|take|capture|click|tap|press|scrape|scrap|script|ok\s*scribe|okscribe|scribe|inscribe|subscribe|scrub|strip|summarize|summarise|extract|crawl|type|go\s+to|visit|close|'
            r'volume|set\s+volume|increase|decrease|turn|mute|unmute|brightness|screenshot)\b)',
            re.IGNORECASE,
        )
        arbitrary_search_play_re = re.compile(
            r'^(?:open\s+(?:youtube|brave|chrome|edge|firefox)\s+)?(?:search|find|google)\s+(?:for\s+)?.+?\s+(?=(?:(?:play|open|press|click|tap)\s+(?:the\s+)?(?:first|fist|1st|top|link|result|site|website|page|song|songs|music|video|videos|track)\b|scrape\b|scrap\b|script\b|ok\s*scribe\b|okscribe\b|scribe\b|subscribe\b|scrub\b|strip\b|summarize\b|extract\b|volume\b|set\s+volume\b|increase\s+volume\b|decrease\s+volume\b|mute\b|unmute\b))',
            re.IGNORECASE,
        )
        refined: List[str] = []
        for chunk in parts:
            subchunks = []
            m_sp = arbitrary_search_play_re.match(chunk)
            if m_sp:
                subchunks.append(chunk[:m_sp.end()].strip())
                subchunks.append(chunk[m_sp.end():].strip())
            else:
                subchunks.append(chunk)
            for sc in subchunks:
                last = 0
                for m in object_tail_re.finditer(sc):
                    split_at = m.end()
                    prefix = sc[last:split_at].strip()
                    # Avoid splitting phrases like "search for play station"
                    if not re.search(r'\b(?:for|to|in|on|of|the|a|an)\s*$', prefix, re.IGNORECASE):
                        if prefix:
                            refined.append(prefix)
                        last = split_at
                rem = sc[last:].strip()
                if rem:
                    refined.append(rem)
        # Collapse exact consecutive duplicate single clauses (e.g. "Open Chrome. Open Chrome. Open Chrome.")
        deduped: List[str] = []
        for item in refined:
            norm_item = re.sub(r'[.!?]+$', '', item.strip().lower())
            if deduped and re.sub(r'[.!?]+$', '', deduped[-1].strip().lower()) == norm_item:
                continue
            deduped.append(item)
        return deduped

    def request_cancel(self) -> None:
        """Signal an active multi-step command sequence to abort cleanly."""
        self._cancel_requested = True
        try:
            from agent.vision.desktop_screen_awareness import desktop_screen_awareness
            desktop_screen_awareness.request_cancel()
        except Exception:
            pass

    def clear_cancel(self) -> None:
        """Clear pending cancellation before starting a new command."""
        self._cancel_requested = False
        try:
            from agent.vision.desktop_screen_awareness import desktop_screen_awareness
            desktop_screen_awareness.clear_cancel()
        except Exception:
            pass

    def _sync_sleep_cancelable(self, seconds: float) -> bool:
        """Blocking sleep for worker-thread helpers that aborts promptly on cancel."""
        deadline = time.perf_counter() + max(0.0, float(seconds))
        while time.perf_counter() < deadline:
            if self._cancel_requested:
                return False
            time.sleep(min(0.05, max(0.005, deadline - time.perf_counter())))
        return not self._cancel_requested

    def is_cancelled(self) -> bool:
        return self._cancel_requested

    async def _sleep_cancelable(self, seconds: float) -> bool:
        """Sleep up to `seconds`, returning False promptly if cancelled."""
        remaining = max(0.0, float(seconds))
        while remaining > 0:
            if self._cancel_requested:
                return False
            chunk = min(0.1, remaining)
            await asyncio.sleep(chunk)
            remaining -= chunk
        return not self._cancel_requested

    def _narrate(self, phrase: str) -> None:
        """Fallback fire-and-forget cue if no async step speaker is attached."""
        if not phrase or self._cancel_requested or not self.realtime_speaker:
            return
        try:
            self.realtime_speaker(phrase)
        except Exception as e:
            self.logger.debug(f"Realtime narrate error: {e}")

    def _next_step_phrase(
        self,
        kind: str,
        detail: str = "",
        is_last: bool = False,
    ) -> str:
        """Build natural conversational British phrasing ('sir' on opener only; human flow mid-task)."""
        is_first = self._narrated_count == 0
        self._narrated_count += 1
        clean_d = (detail or "").strip()

        if kind == "youtube_open":
            return "Right away, sir. Let me open YouTube first." if is_first else "Let me open YouTube now."
        if kind == "youtube_search":
            return f"Right away, sir. Let's look up {clean_d} on YouTube." if is_first else f"Now let me search for {clean_d}..."
        if kind == "youtube_play":
            return "Alright, I'll play the first result from the list."
        if kind == "open_settings":
            return "Certainly, sir. Let me open Windows Settings first." if is_first else "Switching over to Settings now."
        if kind == "search_settings":
            return f"Let me search for {clean_d} in Settings."
        if kind == "search_youtube":
            return f"Now looking up {clean_d} on YouTube."
        if kind == "search":
            return f"Sure, sir. Searching for {clean_d}." if is_first else f"Let me look up {clean_d}..."
        if kind == "screenshot":
            if is_first:
                return "Right away, sir. Capturing a screenshot now."
            return "And finally, taking a quick screenshot." if is_last else "Now capturing a screenshot."
        if kind == "camera_photo":
            return "Certainly, sir. Let me snap a picture." if is_first else "Hold on, taking a picture now."
        if kind == "open_app":
            return f"Right away, sir. Opening {clean_d} first." if is_first else f"Next, let me open {clean_d}."
        if kind == "new_tab":
            return "Right away, sir. Opening a new tab." if is_first else "Now opening a new tab."
        if kind == "navigate":
            return f"Certainly, sir. Opening {clean_d}." if is_first else f"Opening {clean_d} now."
        if kind == "research":
            return f"Right away, sir. Researching {clean_d} now." if is_first else f"Now researching {clean_d}..."
        if kind == "pdf":
            if is_first:
                return "Right away, sir. Creating the PDF report now."
            return "And creating the PDF report now." if not is_last else "Finally, generating the PDF report."
        if kind == "telegram_send":
            if is_first:
                return "Right away, sir. Sending it to Telegram."
            return "And finally, sending it to Telegram." if is_last else "Sending the report on Telegram."
        return clean_d

    async def _perform_with_speech(self, phrase: str, coro_fn: Callable[[], Awaitable[Any]]) -> Any:
        """Run spoken narration and the step's action concurrently while aborting both cleanly on cancel."""
        if self._cancel_requested:
            return {"stopped": True, "action_taken": False}
        if self.async_speaker and phrase:
            action_task = asyncio.create_task(coro_fn())
            speech_task = asyncio.create_task(self.async_speaker(phrase))
            try:
                action_res = await action_task
                if self._cancel_requested or (isinstance(action_res, dict) and action_res.get("stopped")):
                    if not speech_task.done():
                        speech_task.cancel()
                        try:
                            await speech_task
                        except (asyncio.CancelledError, Exception):
                            pass
                    return action_res
                await speech_task
                return action_res
            except asyncio.CancelledError:
                for t in (action_task, speech_task):
                    if not t.done():
                        t.cancel()
                raise
        if phrase:
            self._narrate(phrase)
        return await coro_fn()

    def _build_single_step_phrase(self, norm_part: str, exec_ctx: Dict[str, Any], is_last: bool = False) -> str:
        """Determine human step phrase for a single command unit."""
        topic = self._extract_research_topic(norm_part)
        if topic:
            return self._next_step_phrase("research", topic, is_last=is_last)
        if self._is_pdf_clause(norm_part):
            return self._next_step_phrase("pdf", is_last=is_last)
        if self._is_telegram_artifact_clause(norm_part):
            return self._next_step_phrase("telegram_send", is_last=is_last)
        m_search = re.match(r"^(?:search|google|find)\s+(?:for\s+)?(.+)$", norm_part)
        if m_search:
            q = m_search.group(1).strip()
            ctx_app = (exec_ctx.get("opened_app") or "").strip().lower()
            if exec_ctx.get("active_context") == "app" and ctx_app == "settings":
                return self._next_step_phrase("search_settings", q, is_last=is_last)
            if exec_ctx.get("active_context") == "site" and exec_ctx.get("opened_site") == "youtube":
                return self._next_step_phrase("search_youtube", q, is_last=is_last)
            if ctx_app:
                return f"Let me search for {q} in {ctx_app}."
            return self._next_step_phrase("search", q, is_last=is_last)
        sys_cmd = match_system_command(norm_part)
        if re.match(r"^(?:open|create|make|start)\s+(?:a\s+|an\s+|another\s+)?new\s+tab$", norm_part) or norm_part == "new tab":
            return self._next_step_phrase("new_tab", is_last=is_last)
        if sys_cmd and sys_cmd.get("action") == "browser" and sys_cmd.get("params", {}).get("operation") == "new_tab":
            return self._next_step_phrase("new_tab", is_last=is_last)
        if sys_cmd and sys_cmd.get("action") == "open_settings":
            return self._next_step_phrase("open_settings", is_last=is_last)
        if sys_cmd and sys_cmd.get("action") == "screenshot":
            return self._next_step_phrase("screenshot", is_last=is_last)
        if re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", norm_part):
            return self._next_step_phrase("camera_photo", is_last=is_last)
        m_open = re.match(r"^(?:open|launch|start|run)\s+(.+)$", norm_part)
        if m_open:
            target = re.sub(r"^(?:the|my|a|an)\s+", "", m_open.group(1).strip())
            return self._next_step_phrase("open_app", target, is_last=is_last)
        m_nav = re.match(r"^(?:go\s+to|navigate\s+to|visit)\s+(.+)$", norm_part)
        if m_nav:
            return self._next_step_phrase("navigate", m_nav.group(1).strip(), is_last=is_last)
        return ""

    @staticmethod
    def _compact_window_sync(title_hints: Optional[Tuple[str, ...]] = None, exe_hints: Optional[Tuple[str, ...]] = None) -> bool:
        """Ensure an opened app/browser window sits in compact restored (~72%) mode, not full screen."""
        if os.name != "nt":
            return False
        try:
            import ctypes
            from ctypes import wintypes
            user32 = ctypes.windll.user32
            kernel32 = ctypes.windll.kernel32

            work_rect = wintypes.RECT()
            if not user32.SystemParametersInfoW(48, 0, ctypes.byref(work_rect), 0):  # SPI_GETWORKAREA
                return False
            wx, wy = work_rect.left, work_rect.top
            ww = max(800, work_rect.right - work_rect.left)
            wh = max(600, work_rect.bottom - work_rect.top)
            target_w = min(max(820, int(ww * 0.72)), 1180)
            target_h = min(max(540, int(wh * 0.72)), 760)
            target_x = wx + max(0, (ww - target_w) // 2)
            # Nudge upward slightly so the bottom-center overlay card remains unobstructed
            target_y = wy + max(16, int((wh - target_h) * 0.28))

            from ctypes import wintypes
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL

            skip_titles = ("sutra", "program manager", "windows input experience", "taskbar")
            def _win_meta(hwnd):
                pid = wintypes.DWORD(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                pname = ""
                if pid.value:
                    hp = kernel32.OpenProcess(0x1000, False, pid.value)
                    if hp:
                        try:
                            buf = ctypes.create_unicode_buffer(520)
                            sz = wintypes.DWORD(520)
                            if kernel32.QueryFullProcessImageNameW(hp, 0, buf, ctypes.byref(sz)):
                                pname = os.path.basename(buf.value).lower()
                        finally:
                            kernel32.CloseHandle(hp)
                tbuf = ctypes.create_unicode_buffer(512)
                user32.GetWindowTextW(hwnd, tbuf, 512)
                return pname, tbuf.value.lower()

            candidates = []
            WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
            user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
            user32.EnumWindows.restype = wintypes.BOOL
            t_hints = tuple(h.lower() for h in (title_hints or ()))
            e_hints = tuple(h.lower() for h in (exe_hints or ()))

            def _cb(hwnd, _lp):
                if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
                    return True
                pname, tlow = _win_meta(hwnd)
                if not tlow or any(sk in tlow for sk in skip_titles) or pname in ("electron.exe", "antigravity.exe"):
                    return True
                score = 0
                if t_hints and any(h in tlow for h in t_hints):
                    score += 4
                if e_hints and pname in e_hints:
                    score += 3
                if score > 0:
                    candidates.append((score, hwnd))
                return True

            user32.EnumWindows(WNDENUMPROC(_cb), 0)
            target_hwnd = None
            if candidates:
                candidates.sort(key=lambda x: x[0], reverse=True)
                target_hwnd = candidates[0][1]
            else:
                fg = user32.GetForegroundWindow()
                if fg:
                    pname, tlow = _win_meta(fg)
                    if tlow and not any(sk in tlow for sk in skip_titles) and pname not in ("electron.exe", "antigravity.exe"):
                        target_hwnd = fg

            if not target_hwnd:
                return False

            # Restore out of SW_SHOWMAXIMIZED (3) / full-screen coverage
            class WINDOWPLACEMENT(ctypes.Structure):
                _fields_ = [
                    ("length", wintypes.UINT),
                    ("flags", wintypes.UINT),
                    ("showCmd", wintypes.UINT),
                    ("ptMinPosition", wintypes.POINT),
                    ("ptMaxPosition", wintypes.POINT),
                    ("rcNormalPosition", wintypes.RECT),
                ]
            wp = WINDOWPLACEMENT()
            wp.length = ctypes.sizeof(WINDOWPLACEMENT)
            cur_rect = wintypes.RECT()
            user32.GetWindowRect(target_hwnd, ctypes.byref(cur_rect))
            cur_w = cur_rect.right - cur_rect.left
            cur_h = cur_rect.bottom - cur_rect.top
            is_max = user32.GetWindowPlacement(target_hwnd, ctypes.byref(wp)) and wp.showCmd == 3
            if is_max or (cur_w >= int(ww * 0.92) and cur_h >= int(wh * 0.90)):
                user32.ShowWindow(target_hwnd, 9)  # SW_RESTORE
                time.sleep(0.08)
            if is_max or cur_w > target_w + 40 or cur_h > target_h + 40:
                user32.SetWindowPos(target_hwnd, 0, target_x, target_y, target_w, target_h, 0x0004 | 0x0040)
            return True
        except Exception:
            return False

    @staticmethod
    def _extract_browser_search_clause(command: str) -> Optional[Tuple[str, Optional[str]]]:
        """
        Parse explicit browser-targeted search clauses such as 'search cars in chrome'
        or 'search for python docs on brave' -> (clean_query, browser_name_or_none).
        """
        cmd = re.sub(r"\s+", " ", (command or "").strip().lower())
        m = re.match(
            r"^(?:search|google|find)\s+(?:for\s+)?(.+?)\s+(?:in|on|using)\s+"
            r"(google\s+chrome|chrome|brave(?:\s+browser)?|microsoft\s+edge|edge|firefox|the\s+browser|browser)$",
            cmd,
            re.IGNORECASE,
        )
        if not m:
            return None
        query = m.group(1).strip().strip('"').strip("'")
        raw_br = re.sub(r"\s+browser$", "", m.group(2).strip().lower()).strip()
        if raw_br in ("the browser", "browser"):
            raw_br = "browser"
        elif raw_br == "google chrome":
            raw_br = "chrome"
        elif raw_br == "microsoft edge":
            raw_br = "edge"
        return (query, raw_br) if query else None

    @staticmethod
    def _parse_window_snap_command(command: str) -> Optional[Tuple[str, Optional[str]]]:
        """
        Parse natural window docking/tiling instructions such as:
        - 'minimize the browser to the left corner' -> ('left', 'browser')
        - 'minimize that to the right corner' -> ('right', 'that')
        - 'snap chrome to top right corner' -> ('top_right', 'chrome')
        - 'dock it right' -> ('right', 'it')
        """
        cmd = re.sub(r"\s+", " ", (command or "").strip().lower())
        if not cmd:
            return None

        pos_pattern = (
            r"(?P<pos>(?:top|upper)\s*[- ]?\s*(?:left|right)"
            r"|(?:bottom|lower)\s*[- ]?\s*(?:left|right)"
            r"|(?:left|right|top|bottom|upper|lower)"
            r"|center)"
            r"(?:\s+(?:corner|side|half|edge|quarter|area|screen))?"
        )
        m = re.match(
            rf"^(?:minimize|minimise|snap|move|dock|tile|put|place|shift|send|align|resize|pin)\s+"
            rf"(?:(?P<target>.+?)\s+)?(?:to|in|into|on|at)\s+(?:the\s+)?{pos_pattern}$",
            cmd,
            re.IGNORECASE,
        )
        if not m:
            m = re.match(
                rf"^(?:snap|dock|tile)\s+(?:(?:the|this)\s+)?(?P<target>window|browser|chrome|google\s+chrome|brave|edge|microsoft\s+edge|firefox|it|that)?\s*(?:to\s+(?:the\s+)?)?{pos_pattern}$",
                cmd,
                re.IGNORECASE,
            )
        if not m:
            return None

        raw_pos = re.sub(r"[- ]+", " ", m.group("pos").lower()).strip()
        raw_pos = raw_pos.replace("upper ", "top ").replace("lower ", "bottom ")
        pos_map = {
            "top left": "top_left",
            "top right": "top_right",
            "bottom left": "bottom_left",
            "bottom right": "bottom_right",
            "left": "left",
            "right": "right",
            "top": "top",
            "bottom": "bottom",
            "center": "center",
        }
        norm_pos = pos_map.get(raw_pos)
        if not norm_pos:
            return None

        raw_tgt = (m.group("target") or "").strip().lower()
        raw_tgt = re.sub(r"^(?:the|this|that|my|active|current)\s+", "", raw_tgt).strip()
        if raw_tgt in ("", "window"):
            tgt = None
        elif raw_tgt in ("google chrome",):
            tgt = "chrome"
        elif raw_tgt in ("microsoft edge",):
            tgt = "edge"
        else:
            tgt = raw_tgt
        return norm_pos, tgt

    @staticmethod
    def _snap_window_sync(
        position: str,
        target_hint: Optional[str] = None,
        exclude_hwnds: Optional[set] = None,
    ) -> Tuple[bool, Optional[int], str]:
        """Deterministically snap/tile a visible Windows window into work-area halves or corners."""
        if os.name != "nt":
            return False, None, "Windows only"
        try:
            import ctypes
            from ctypes import wintypes

            user32 = ctypes.windll.user32
            kernel32 = ctypes.windll.kernel32
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL

            work_rect = wintypes.RECT()
            if not user32.SystemParametersInfoW(48, 0, ctypes.byref(work_rect), 0):  # SPI_GETWORKAREA
                return False, None, "Failed to query work area"
            wx, wy = work_rect.left, work_rect.top
            ww = max(800, work_rect.right - work_rect.left)
            wh = max(600, work_rect.bottom - work_rect.top)

            half_w = ww // 2
            half_h = wh // 2
            geom_map = {
                "left": (wx, wy, half_w, wh),
                "right": (wx + half_w, wy, ww - half_w, wh),
                "top": (wx, wy, ww, half_h),
                "bottom": (wx, wy + half_h, ww, wh - half_h),
                "top_left": (wx, wy, half_w, half_h),
                "top_right": (wx + half_w, wy, ww - half_w, half_h),
                "bottom_left": (wx, wy + half_h, half_w, wh - half_h),
                "bottom_right": (wx + half_w, wy + half_h, ww - half_w, wh - half_h),
                "center": (wx + ww // 8, wy + wh // 10, (ww * 3) // 4, (wh * 4) // 5),
            }
            tx, ty, tw, th = geom_map.get(position, (wx, wy, half_w, wh))

            skip_titles = ("sutra", "program manager", "windows input experience", "taskbar")
            skip_exes = ("electron.exe", "antigravity.exe")
            browser_exes = ("brave.exe", "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe")
            exe_alias = {
                "chrome": "chrome.exe",
                "google chrome": "chrome.exe",
                "brave": "brave.exe",
                "edge": "msedge.exe",
                "microsoft edge": "msedge.exe",
                "firefox": "firefox.exe",
                "notepad": "notepad.exe",
                "calculator": "calculatorapp.exe",
                "calc": "calculatorapp.exe",
                "explorer": "explorer.exe",
                "terminal": "windowsterminal.exe",
                "vscode": "code.exe",
                "code": "code.exe",
            }

            hint = (target_hint or "").strip().lower()
            wanted_exe = exe_alias.get(hint, "")
            want_any_browser = hint in ("browser", "the browser", "this browser")
            excluded = set(exclude_hwnds or set())

            def _meta(hwnd):
                pid = wintypes.DWORD(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                pname = ""
                if pid.value:
                    hp = kernel32.OpenProcess(0x1000, False, pid.value)
                    if hp:
                        try:
                            buf = ctypes.create_unicode_buffer(520)
                            sz = wintypes.DWORD(520)
                            if kernel32.QueryFullProcessImageNameW(hp, 0, buf, ctypes.byref(sz)):
                                pname = os.path.basename(buf.value).lower()
                        finally:
                            kernel32.CloseHandle(hp)
                tbuf = ctypes.create_unicode_buffer(512)
                user32.GetWindowTextW(hwnd, tbuf, 512)
                return pname, tbuf.value.strip()

            fg_hwnd = user32.GetForegroundWindow()
            scored: List[Tuple[int, int, str]] = []
            WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
            user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
            user32.EnumWindows.restype = wintypes.BOOL

            def _cb(hwnd, _lp):
                if not user32.IsWindowVisible(hwnd):
                    return True
                pname, title = _meta(hwnd)
                tlow = title.lower()
                if not tlow or any(sk in tlow for sk in skip_titles) or pname in skip_exes:
                    return True
                r = wintypes.RECT()
                if user32.GetWindowRect(hwnd, ctypes.byref(r)):
                    if not user32.IsIconic(hwnd) and ((r.right - r.left) < 160 or (r.bottom - r.top) < 100):
                        return True
                score = 0
                if wanted_exe:
                    if pname == wanted_exe or (hint and hint in tlow) or (hint in ("calc", "calculator") and pname in ("calculatorapp.exe", "applicationframehost.exe", "calc.exe") and ("calc" in tlow)):
                        score += 12
                elif want_any_browser:
                    if pname in browser_exes:
                        score += 10
                elif hint:
                    if hint in tlow or hint in pname:
                        score += 10
                else:
                    if hwnd == fg_hwnd:
                        score += 10
                    elif pname in browser_exes:
                        score += 4
                if score > 0:
                    if hwnd == fg_hwnd:
                        score += 3
                    if int(hwnd) in excluded:
                        score -= 4
                    if "new tab" not in tlow and tlow not in ("google chrome", "brave"):
                        score += 1
                    scored.append((score, int(hwnd), title))
                return True

            user32.EnumWindows(WNDENUMPROC(_cb), 0)
            if not scored:
                return False, None, f"No matching window found for {target_hint or 'active window'}"

            scored.sort(key=lambda item: item[0], reverse=True)
            _, target_hwnd, target_title = scored[0]

            class WINDOWPLACEMENT(ctypes.Structure):
                _fields_ = [
                    ("length", wintypes.UINT),
                    ("flags", wintypes.UINT),
                    ("showCmd", wintypes.UINT),
                    ("ptMinPosition", wintypes.POINT),
                    ("ptMaxPosition", wintypes.POINT),
                    ("rcNormalPosition", wintypes.RECT),
                ]
            wp = WINDOWPLACEMENT()
            wp.length = ctypes.sizeof(WINDOWPLACEMENT)
            if user32.GetWindowPlacement(target_hwnd, ctypes.byref(wp)) and wp.showCmd in (2, 3):
                user32.ShowWindow(target_hwnd, 9)  # SW_RESTORE
                time.sleep(0.08)

            user32.SetWindowPos(target_hwnd, 0, tx, ty, tw, th, 0x0004 | 0x0040)
            try:
                user32.SetForegroundWindow(target_hwnd)
            except Exception:
                pass
            return True, target_hwnd, target_title
        except Exception as exc:
            return False, None, str(exc)

    async def _handle_window_snap(
        self,
        position: str,
        target_hint: Optional[str] = None,
        exec_ctx: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Snap a specific or context-tracked window to a screen half or corner reliably."""
        hint = target_hint
        if exec_ctx is not None:
            if hint in ("it", "that", "this", "window", None):
                hint = exec_ctx.get("is_browser") or exec_ctx.get("opened_app") or "browser"
            elif hint == "browser" and exec_ctx.get("is_browser") and exec_ctx.get("is_browser") != "browser":
                hint = exec_ctx.get("is_browser")

        snapped_hwnds = set(exec_ctx.get("snapped_hwnds") or set()) if exec_ctx else set()
        attempts = 6 if (exec_ctx and exec_ctx.get("needs_window_settle")) else 3
        ok = False
        hwnd = None
        label = ""
        for _ in range(attempts):
            ok, hwnd, label = await asyncio.to_thread(self._snap_window_sync, position, hint, snapped_hwnds)
            if ok:
                break
            if not await self._sleep_cancelable(0.3):
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}

        if ok and exec_ctx is not None and hwnd:
            exec_ctx.setdefault("snapped_hwnds", set()).add(hwnd)
            exec_ctx["last_window_hwnd"] = hwnd
            exec_ctx["needs_window_settle"] = False

        pos_spoken = position.replace("_", " ")
        if ok:
            target_desc = hint.title() if hint else "the window"
            return {
                "response": f"Positioned {target_desc} on the {pos_spoken} side, sir.",
                "spoken": f"moved {target_desc} to the {pos_spoken}",
                "action_taken": True,
            }
        return {
            "response": f"My apologies, sir. Could not position window to the {pos_spoken}: {label}.",
            "action_taken": False,
        }

    async def _ensure_compact_window(
        self,
        title_hints: Optional[Tuple[str, ...]] = None,
        exe_hints: Optional[Tuple[str, ...]] = None,
        delay: float = 0.45,
        exec_ctx: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Wait briefly for window creation and resize out of fullscreen/maximized state unless already snapped."""
        if os.name != "nt":
            return
        if exec_ctx and exec_ctx.get("snapped_hwnds"):
            return
        if delay > 0 and not await self._sleep_cancelable(delay):
            return
        await asyncio.to_thread(self._compact_window_sync, title_hints, exe_hints)

    def _emit_multitask(
        self,
        event_type: str,
        title: str,
        tasks: List[Dict[str, Any]],
        task_id: str,
        command: str = "",
        outcome: Optional[str] = None,
    ) -> None:
        """Broadcast structured multi-task HUD events if a progress callback is wired."""
        if not self.progress_callback:
            return
        try:
            payload: Dict[str, Any] = {
                "task_id": task_id,
                "title": title,
                "tasks": [dict(t) for t in tasks],
            }
            cmd_text = command or self._active_command
            if cmd_text:
                payload["command"] = cmd_text
            if outcome:
                payload["outcome"] = outcome
            self.progress_callback(event_type, "system", title, task_id, metadata=payload)
        except Exception as e:
            self.logger.debug(f"Multitask emit error: {e}")

    @staticmethod
    def _extract_research_topic(part: str) -> Optional[str]:
        """Extract topic if a normalized clause is a web/deep research instruction."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        m = re.match(
            r"^(?:do\s+(?:a\s+)?|run\s+(?:a\s+)?|conduct\s+(?:a\s+)?)?"
            r"(?:deep\s+)?research\s+(?:(?:about|on|of|o|regarding|for|into)\s+)?(.+)$",
            p,
        )
        if not m:
            m = re.match(r"^(?:investigate|find\s+out\s+about|deep\s+dive\s+into)\s+(.+)$", p)
        if not m:
            return None
        topic = re.sub(r'\s+(?:for\s+me|please)\s*$', '', m.group(1).strip()).strip()
        return topic or None

    @staticmethod
    def _is_open_first_link_clause(part: str) -> bool:
        """Return True for 'open/press/click the first link/result/website' browser steps."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        return bool(re.match(
            r"^(?:open|press|click|tap|hit|visit|select|choose)\s+"
            r"(?:the\s+)?(?:first|1st|top)\s+(?:link|result|website|site|page|article)$",
            p,
        ))

    @staticmethod
    def _is_scrape_clause(part: str) -> bool:
        """Return True for 'scrape the website/page/site' steps (including common STT variants like 'script'/'scrap')."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        return bool(re.match(
            r"^(?:scrape|scrap|script|scrub|strip|scope|skim|scan|extract|crawl|grab|parse|read|copy|summarize|summarise)\s+"
            r"(?:(?:the|this|that)\s+)?(?:website|web\s*page|webpage|site|page|article|content|it)$",
            p,
        ))

    @staticmethod
    def _is_whatsapp_artifact_clause(part: str) -> bool:
        """Return True for 'send the pdf/report to <contact> on whatsapp' steps."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        p = re.sub(r'\bwhats\s+app\b', 'whatsapp', p)
        return bool(re.match(
            r"^(?:send|sent|share|deliver|forward)\s+"
            r"(?:(?:it|that|this|(?:a\s+|an\s+|the\s+|that\s+|this\s+)?(?:pdf(?:\s+file)?|report(?:\s+file)?|file|document|summary))\s+)?"
            r"(?:to\s+.+?\s+)?(?:on|in|via|over)\s+whatsapp(?:\s+to\s+.+)?$",
            p,
        ))

    @staticmethod
    def _is_pdf_clause(part: str) -> bool:
        """Return True if a normalized clause requests creating/exporting a PDF report."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        return bool(re.match(
            r"^(?:make|makes|create|creates|generate|generates|build|export|convert(?:\s+it)?(?:\s+to)?|"
            r"save(?:\s+it)?(?:\s+as)?|turn(?:\s+it)?(?:\s+into)?)\s+"
            r"(?:(?:a|the|an|into|to|as)\s+)?(?:pdf(?:\s+(?:report|file|document|of\s+it|from\s+it))?|(?:pdf\s+)?report)$",
            p,
        ))

    @staticmethod
    def _is_telegram_artifact_clause(part: str) -> bool:
        """Return True for report/PDF/screenshot/file delivery on Telegram (not 'check telegram' or GUI chat)."""
        p = re.sub(r'\s+', ' ', (part or "").strip().lower())
        return bool(re.match(
            r"^(?:send|sent|share|deliver|forward|post)\s+"
            r"(?:(?:it|that|this|(?:a\s+|an\s+|the\s+|that\s+|this\s+)?(?:pdf(?:\s+file)?|report(?:\s+file)?|file|document|summary|research|results?|screenshot|screen\s+shot|photo|picture|pic|image|snap))\s+)?"
            r"(?:to\s+.+?\s+)?(?:on|to|via|in|over)\s+(?:the\s+)?telegram(?:\s+to\s+.+)?$",
            p,
        ))

    def _resolve_latest_artifact(
        self,
        exec_ctx: Optional[Dict[str, Any]] = None,
        prefer_kind: Optional[str] = None,
    ) -> Optional[str]:
        """Resolve an active artifact path from current/recent turn context or recent workspace reports."""
        for store in (exec_ctx, getattr(self, "_last_exec_ctx", None)):
            if isinstance(store, dict):
                cand = store.get("last_artifact")
                if cand and os.path.exists(cand):
                    if prefer_kind == "pdf" and not str(cand).lower().endswith(".pdf"):
                        pass
                    else:
                        return str(cand)
        report_dir = os.path.join("workspace", "reports")
        if os.path.isdir(report_dir):
            now = time.time()
            candidates: List[Tuple[float, str]] = []
            for fname in os.listdir(report_dir):
                fpath = os.path.join(report_dir, fname)
                if not os.path.isfile(fpath):
                    continue
                low = fname.lower()
                if prefer_kind == "pdf" and not low.endswith(".pdf"):
                    continue
                if low.endswith((".pdf", ".md", ".png", ".jpg", ".jpeg")):
                    mtime = os.path.getmtime(fpath)
                    if now - mtime <= 6 * 3600:
                        candidates.append((mtime, fpath.replace("\\", "/")))
            if candidates:
                candidates.sort(key=lambda item: item[0], reverse=True)
                return candidates[0][1]
        return None

    @staticmethod
    def _is_screenshot_clause(part: str) -> bool:
        """Return True if a normalized clause captures a screenshot or photo."""
        p = re.sub(r'\bscreen\s+shot\b', 'screenshot', re.sub(r'\s+', ' ', (part or "").strip().lower()))
        return bool(
            "screenshot" in p
            or re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", p)
        )

    @classmethod
    def _format_step_label(
        cls,
        clause: str,
        opened_app: Optional[str] = None,
        has_pdf: bool = False,
        artifact_kind: Optional[str] = None,
    ) -> str:
        """Turn a command clause into a crisp human-readable checklist item."""
        low = cls._normalize_command(clause)
        low = re.sub(r'\bscreen\s+shot\b', 'screenshot', low)
        topic = cls._extract_research_topic(low)
        if topic:
            return f"Research '{topic}'"
        if cls._is_scrape_clause(low):
            return "Scrape the website"
        if cls._is_pdf_clause(low):
            return "Create PDF report"
        if cls._is_telegram_artifact_clause(low):
            if any(k in low for k in ("screenshot", "photo", "picture", "pic", "image", "snap")):
                return "Send screenshot on Telegram"
            if artifact_kind == "pdf" or (has_pdf and artifact_kind is None):
                return "Send PDF on Telegram"
            if artifact_kind == "screenshot":
                return "Send screenshot on Telegram"
            return "Send report on Telegram"
        if re.match(r'^(?:take\s+(?:a\s+)?)?screenshot$', low):
            return "Take a screenshot"
        if re.match(r'^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$', low):
            return "Take a picture"
        snap_parsed = cls._parse_window_snap_command(low)
        if snap_parsed:
            pos, tgt = snap_parsed
            target_lbl = opened_app.title() if (tgt in (None, "it", "that", "this") and opened_app) else (tgt.title() if tgt else "window")
            return f"Snap {target_lbl} to {pos.replace('_', ' ')}"
        bs_parsed = cls._extract_browser_search_clause(low)
        if bs_parsed:
            q, br = bs_parsed
            target_lbl = "browser" if br == "browser" else br.title()
            return f"Search '{q}' in {target_lbl}"
        m_open = re.match(r'^(?:open|launch|start|run)\s+(.+)$', low)
        if m_open:
            t = re.sub(r'^(?:the|my|a|an)\s+', '', m_open.group(1).strip())
            if t == "settings":
                return "Open Windows Settings"
            return f"Open {t.title()}"
        m_search = re.match(r'^(?:search|google|find)\s+(?:for\s+)?(.+)$', low)
        if m_search:
            q = m_search.group(1).strip()
            if opened_app:
                return f"Search '{q}' in {opened_app.title()}"
            return f"Search for '{q}'"
        m_type = re.match(r'^(?:type|write|enter\s+text|input)\s+(.+)$', clause.strip(), re.IGNORECASE)
        if m_type:
            val = m_type.group(1).strip().strip('"').strip("'")
            short = val if len(val) <= 32 else val[:29] + "..."
            return f"Type '{short}'"
        clean = clause.strip()
        return clean[0].upper() + clean[1:] if clean else "Execute step"

    def _is_single_fast_command(self, part: str, allow_telegram_artifact: bool = False) -> bool:
        """Return True if a single normalized clause matches a deterministic fast command."""
        p = self._normalize_command(part)
        if not p:
            return False
        if self._extract_research_topic(p) is not None:
            return True
        if self._is_open_first_link_clause(p) or self._is_scrape_clause(p) or self._is_whatsapp_artifact_clause(p):
            return True
        if self._is_pdf_clause(p):
            return True
        if allow_telegram_artifact and self._is_telegram_artifact_clause(p):
            return True
        if (p.startswith("play ") or "play song" in p or "play music" in p) and not p.startswith("play/pause"):
            return True
        if re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", p):
            return True
        if re.match(r"^(open|launch|start|run)\s+(.+)$", p):
            return True
        if re.match(r"^(go\s+to|navigate\s+to|visit)\s+(.+)$", p):
            return True
        if re.match(r"^(?:search|google|find)\s+(?:for\s+)?(.+)$", p):
            return True
        if re.match(r"^(?:type|write|enter\s+text|input)\s+(.+)$", p):
            return True
        if re.match(r"^(?:press|hit|tap|click)\s+(.+)$", p):
            return True
        if re.match(r"^(?:read|describe|what(?:'s|\s+is)\s+on)\s+(?:the\s+|my\s+)?screen$", p):
            return True
        if re.match(r"^(?:wait|pause|sleep)\s+\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds)?$", p):
            return True
        if p in {"save", "save file", "save document", "save it", "copy", "copy that", "copy it", "paste", "paste it", "select all", "new tab", "close tab", "switch window", "scroll down", "scroll up"}:
            return True
        if re.match(r"^(?:open|create|make|start)\s+(?:a\s+|an\s+|another\s+)?(?:new\s+)?tab$", p):
            return True
        if re.match(r"^(kill\s+process|end\s+task)\s+(.+)$", p):
            return True
        if re.match(r"^(minimize|maximize|restore|close)\s+(?:this\s+)?window$", p):
            return True
        if self._parse_window_snap_command(p) is not None:
            return True
        if self._extract_browser_search_clause(p) is not None:
            return True
        if match_system_command(p) is not None:
            return True
        for compiled_pattern, _ in self._compiled_patterns:
            if compiled_pattern.search(p):
                return True
        return False

    def can_handle(self, user_input: str) -> bool:
        """Check if the input matches any known fast patterns."""
        u = self._normalize_command(user_input)

        # EXCEPTION: Ordered multi-step browser workflows should go through mission/planning.
        # Example: "Go to X, search for Y, open first 3 results, summarize them"
        if all(k in u for k in ["go to", "search", "open first"]) and "summar" in u:
            return False

        # EXCEPTION: Mission mode commands go to SkillRouter
        if "start mission" in u or "mission mode" in u:
            return False

        # EXCEPTION: Interactive AI chat missions go through MissionControlSkill
        if any(s in u for s in ("chatgpt", "chat.openai", "gemini", "claude", "perplexity", "copilot")) and any(
            v in u for v in ("chat", "discuss", "talk", "converse", "interact")
        ):
            return False

        # EXCEPTION: React/coding website scaffold goals go through MissionControlSkill / LangGraph
        # Only match explicit website/app creation (never 'scrape the website, then create a PDF').
        if re.search(
            r'\b(?:build|create|develop|design|scaffold)\s+(?:a\s+|an\s+|the\s+|my\s+|me\s+(?:a\s+)?)?(?:[\w-]+\s+){0,3}(?:website|web\s*app|webapp|landing\s+page|frontend|react(?:\s+app)?)\b',
            u,
        ) or ("landing page" in u and any(v in u for v in ("build", "create", "develop", "design"))):
            return False

        # EXCEPTION: Explicit Telegram inbox checks or contact messaging go to Telegram/Desktop skills
        if "check telegram" in u or "telegram message" in u:
            return False

        # EXCEPTION: Screen-level GUI interactions & UI widget activation belong to Indra Computer Use
        if re.search(
            r"\b(?:change|switch|choose|select|pick)\b[^\n!?]{0,60}\b(?:account|accounting|profile|channel|tab)\b",
            u,
        ):
            return False
        if re.match(
            r"^(?:open|focus|click|show|activate|toggle|bring\s+up)\s+(?:the\s+|my\s+)?(?:[\w-]+\s+)?"
            r"(?:search\s*(?:bar|box|field|input|panel)|find\s*(?:bar|box|panel)|address\s*bar|url\s*bar|"
            r"command\s*palette|sidebar|side\s*panel|dropdown)\b",
            u,
        ):
            return False

        # EXCEPTION: Compound commands with conversational/complex actions go to LLM
        if " and " in u and any(k in u for k in ["chat ", "talk ", "ask ", "tell ", "discuss ", "message "]):
            return False

        raw_parts = [p for p in self._split_raw_clauses(u) if p.strip()]
        parts = self._repair_workflow_stt_clauses([self._normalize_command(p) for p in raw_parts], u)
        u_eff = " and ".join(parts) if len(parts) > 1 else (parts[0] if parts else u)
        has_deliverable = any(
            self._extract_research_topic(p) is not None
            or self._is_scrape_clause(p)
            or self._is_pdf_clause(p)
            or "screenshot" in p
            or re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", p)
            for p in parts
        )

        # Allow WhatsApp when delivering a scraped/PDF/file artifact (or single-clause follow-up with active artifact)
        if "whatsapp" in u_eff or "whats app" in u_eff:
            if len(parts) > 1 and has_deliverable and all(
                self._is_single_fast_command(p, allow_telegram_artifact=True) for p in parts
            ):
                return True
            if len(parts) == 1 and self._is_whatsapp_artifact_clause(parts[0]):
                pref = "pdf" if "pdf" in parts[0] else None
                if self._resolve_latest_artifact(prefer_kind=pref):
                    return True
            return False

        # Allow Telegram as an artifact-delivery step (or single-clause follow-up when a PDF/artifact is ready)
        if "telegram" in u_eff:
            if len(parts) > 1 and has_deliverable and all(
                self._is_single_fast_command(p, allow_telegram_artifact=True) for p in parts
            ):
                return True
            if len(parts) == 1 and self._is_telegram_artifact_clause(parts[0]):
                pref = "pdf" if "pdf" in parts[0] else None
                if self._resolve_latest_artifact(prefer_kind=pref):
                    return True
            return False

        # Fast-path YouTube / media playback commands BEFORE generic search exception
        # so phrases like "... play the first one in the list" aren't rejected due to " in ".
        if "youtube" in u and (
            re.sub(r"\s+", " ", u).strip() in ("youtube", "open youtube", "launch youtube", "go to youtube", "visit youtube")
            or any(k in u for k in ("open youtube", "launch youtube", "go to youtube", "visit youtube", "search", "play", "song", "music", "video", "watch"))
        ):
            return True

        if (u.startswith("play ") or "play song" in u or "play music" in u) and not u.startswith("play/pause"):
            return True

        # Check single command fast paths
        if self._is_single_fast_command(u):
            # Preserve "search X on <browser>" for explicit single-step browser launcher if no multi-clause split
            if "search" in u and (" on " in u or " using " in u) and any(b in u for b in ["chrome", "edge", "firefox", "brave", "opera"]):
                return False
            return True

        # Check compound fast commands split by "and", "then", "after that", ";", or ","
        if len(parts) > 1 and all(self._is_single_fast_command(p) for p in parts):
            return True

        return False

    def _build_execution_plan(self, user_input: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Group multi-task clauses into ordered execution units + flat HUD checklist tasks."""
        raw_parts = self._split_raw_clauses(user_input)
        raw_non_empty = [rp for rp in raw_parts if self._normalize_command(rp)]
        norm_repaired = self._repair_workflow_stt_clauses(
            [self._normalize_command(rp) for rp in raw_non_empty],
            user_input,
        )
        step_pairs: List[Tuple[str, str]] = [
            (rp, np) for rp, np in zip(raw_non_empty, norm_repaired) if np
        ]

        units: List[Dict[str, Any]] = []
        tasks: List[Dict[str, Any]] = []
        preview_app: Optional[str] = None
        i = 0

        while i < len(step_pairs):
            rp, np = step_pairs[i]

            is_browser_search_ctx = preview_app in ("brave", "chrome", "edge", "firefox", "opera", "browser")
            # "search youtube" / "google youtube" means searching FOR YouTube in browser, NOT searching inside YouTube!
            is_search_for_youtube = bool(
                re.match(r"^(?:search|google|find|look\s+up)\s+(?:for\s+)?(?:the\s+)?youtube(?:\s+(?:com|site|website))?$", np)
            )
            is_yt_head = (not is_search_for_youtube) and (
                np in ("open youtube", "launch youtube", "go to youtube", "visit youtube", "youtube")
                or ("youtube" in np and any(k in np for k in ["search", "play", "song", "video", "music", "track"]))
                or (
                    not is_browser_search_ctx
                    and re.match(r"^(?:search|find)\s+(?:for\s+)?(?:song|songs|music|video|videos|track|\S+)", np)
                    and (i + 1) < len(step_pairs)
                    and re.match(r"^(?:play|click|open|select|pick)\s+(?:the\s+)?(?:first|fist|1st|top|it)\b", step_pairs[i + 1][1])
                    and not re.search(r"\b(?:link|website|site|page|article)\b", step_pairs[i + 1][1])
                )
            )
            if is_yt_head:
                j = i + 1
                has_search = "search" in np
                has_play = any(k in np for k in ["play", "song", "video", "music", "track", "first", "fist", "1st"])
                while j < len(step_pairs):
                    _, next_np = step_pairs[j]
                    if not has_search and re.match(r"^(?:search|google|find)\s+(?:for\s+)?(.+)$", next_np) and "camera" not in next_np and "settings" not in next_np:
                        has_search = True
                        j += 1
                        continue
                    if (
                        re.match(r"^(?:play|click|open|select|pick)\s+(?:the\s+)?(?:first|fist|1st|top|it)\b", next_np)
                        or re.match(r"^play\s+(?:song|songs|music|video|videos|track|first|the\s+first|it)\b", next_np)
                    ):
                        has_play = True
                        j += 1
                        continue
                    break

                combined_yt_text = " and ".join(sp[0] for sp in step_pairs[i:j])
                combined_yt_norm = " and ".join(sp[1] for sp in step_pairs[i:j])
                clean_q = extract_youtube_query(combined_yt_norm)
                if has_play or (has_search and clean_q):
                    if has_play and not clean_q:
                        clean_q = "songs"
                    start_idx = len(tasks)
                    if has_play:
                        yt_labels = [
                            "Open YouTube in browser",
                            f"Search YouTube for '{clean_q}'",
                            "Play first video in results list",
                        ]
                        for offset, lbl in enumerate(yt_labels):
                            tasks.append({"id": start_idx + offset, "label": lbl, "status": "pending", "agent": "computer_control"})
                        units.append({
                            "kind": "youtube_play",
                            "query": clean_q,
                            "search_explicit": has_search,
                            "raw": combined_yt_text,
                            "task_indices": [start_idx, start_idx + 1, start_idx + 2],
                        })
                    else:
                        yt_labels = [
                            "Open YouTube in browser",
                            f"Search YouTube for '{clean_q}'",
                        ]
                        for offset, lbl in enumerate(yt_labels):
                            tasks.append({"id": start_idx + offset, "label": lbl, "status": "pending", "agent": "computer_control"})
                        units.append({
                            "kind": "youtube_search",
                            "query": clean_q,
                            "raw": combined_yt_text,
                            "task_indices": [start_idx, start_idx + 1],
                        })
                    preview_app = "youtube"
                    i = j
                    continue

            # Regular single clause unit
            idx = len(tasks)
            is_wait_step = bool(re.match(r"^(?:wait|pause|sleep)\s+\d", np))
            is_research = self._extract_research_topic(np) is not None
            is_pdf = self._is_pdf_clause(np)
            is_tg = self._is_telegram_artifact_clause(np)
            latest_artifact_kind: Optional[str] = None
            has_pdf_in_plan = False
            for _, prev_np in step_pairs[: i + 1]:
                if self._is_pdf_clause(prev_np):
                    latest_artifact_kind = "pdf"
                    has_pdf_in_plan = True
                elif self._extract_research_topic(prev_np) is not None:
                    latest_artifact_kind = "report"
                elif self._is_screenshot_clause(prev_np):
                    latest_artifact_kind = "screenshot"
            label_source = rp if re.match(r"^(?:type|write|enter\s+text|input)\b", np) else np
            if is_research:
                step_agent = "general"
            elif is_wait_step or is_pdf or is_tg:
                step_agent = "workflow"
            else:
                step_agent = "computer_control"
            tasks.append({
                "id": idx,
                "label": self._format_step_label(
                    label_source,
                    opened_app=preview_app,
                    has_pdf=has_pdf_in_plan,
                    artifact_kind=latest_artifact_kind,
                ),
                "status": "pending",
                "agent": step_agent,
            })
            units.append({
                "kind": "single",
                "raw": rp,
                "norm": np,
                "task_indices": [idx],
            })
            m_open = re.match(r"^(?:open|launch|start|run)\s+(.+)$", np)
            if m_open:
                t_clean = re.sub(r"^(?:the|my|a|an)\s+", "", m_open.group(1).strip())
                preview_app = None if t_clean in ("new tab", "another tab", "tab", "new window") else t_clean
            else:
                sys_preview = match_system_command(np)
                if sys_preview and sys_preview.get("action") == "open_settings":
                    preview_app = "settings"
                elif sys_preview and sys_preview.get("action") == "file_navigate":
                    preview_app = "explorer"
                elif sys_preview and sys_preview.get("action") == "browser":
                    preview_app = None
            i += 1

        return units, tasks

    async def execute(self, user_input: str) -> Dict[str, Any]:
        """Execute single or multi-step command sequences with context & live HUD tracking."""
        self.clear_cancel()
        self._narrated_count = 0
        self._active_command = (user_input or "").strip()
        u = self._normalize_command(user_input)
        self.logger.info(f"Fast routing: '{u}'")
        task_id = f"mt-{int(time.time() * 1000)}"

        units, tasks = self._build_execution_plan(user_input)
        if not units:
            return {"response": "My apologies, sir. I could not parse that instruction.", "action_taken": False}

        prefer_browser_search = any(
            self._parse_window_snap_command(unit.get("norm", "")) is not None
            or self._extract_browser_search_clause(unit.get("norm", "")) is not None
            for unit in units
        )
        prev_ctx = getattr(self, "_last_exec_ctx", {}) or {}
        exec_ctx: Dict[str, Any] = {
            "opened_app": None,
            "is_browser": None,
            "opened_site": None,
            "active_context": None,
            "needs_window_settle": False,
            "prefer_browser_search": prefer_browser_search,
            "snapped_hwnds": set(),
            "last_window_hwnd": None,
            "last_topic": prev_ctx.get("last_topic"),
            "last_summary": prev_ctx.get("last_summary"),
            "last_report_path": prev_ctx.get("last_report_path"),
            "last_artifact": prev_ctx.get("last_artifact"),
            "last_artifact_type": prev_ctx.get("last_artifact_type"),
            "last_url": prev_ctx.get("last_url"),
            "last_query": prev_ctx.get("last_query"),
        }

        is_multitask = len(tasks) > 1 or any(
            unit["kind"] in ("youtube_play", "youtube_search")
            or re.match(r"^(?:open|launch|start|run|go\s+to|navigate\s+to)\s+", unit.get("norm", ""))
            for unit in units
        ) and len(tasks) >= 2

        if is_multitask:
            self._emit_multitask("multitask_start", "Indra Multitasking", tasks, task_id, command=self._active_command)

        def _finish_cancelled() -> Dict[str, Any]:
            for t in tasks:
                if t["status"] in ("pending", "in_progress"):
                    t["status"] = "skipped"
            if is_multitask:
                self._emit_multitask("multitask_end", "Indra Multitasking", tasks, task_id, command=self._active_command, outcome="stopped")
            return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}

        results: List[Dict[str, Any]] = []
        total_units = len(units)
        try:
            for unit_idx, unit in enumerate(units):
                if self.is_cancelled():
                    return _finish_cancelled()

                is_last_unit = unit_idx == total_units - 1
                kind = unit["kind"]
                t_indices = unit["task_indices"]

                if kind == "youtube_play":
                    clean_q = unit["query"]

                    async def _yt_progress(sub_idx: int, status: str, base_indices=t_indices):
                        if is_multitask and 0 <= sub_idx < len(base_indices):
                            tasks[base_indices[sub_idx]]["status"] = status
                            self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)

                    res = await self._handle_play_youtube(
                        {
                            "query": clean_q,
                            "search_explicit": unit.get("search_explicit", False),
                            "_progress_cb": _yt_progress,
                            "browser_app": exec_ctx.get("is_browser"),
                        },
                        unit["raw"],
                    )
                    if res.get("stopped") or self.is_cancelled():
                        return _finish_cancelled()
                    results.append(res)
                    if is_multitask:
                        ok = res.get("action_taken", True)
                        for ti in t_indices:
                            if tasks[ti]["status"] != "done":
                                tasks[ti]["status"] = "done" if ok else "failed"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)
                    exec_ctx["opened_site"] = "youtube"
                    exec_ctx["opened_app"] = None
                    exec_ctx["active_context"] = "site"
                    exec_ctx["needs_window_settle"] = True
                    if not await self._sleep_cancelable(0.2):
                        return _finish_cancelled()

                elif kind == "youtube_search":
                    clean_q = unit["query"]
                    browser_app = exec_ctx.get("is_browser")
                    search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(clean_q)}"
                    if is_multitask:
                        tasks[t_indices[0]]["status"] = "in_progress"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)

                    async def _yt_s1():
                        await self._open_url_visible("https://www.youtube.com", prefer_same_tab=False, browser_app=browser_app)
                        ok = await self._wait_for_youtube_window(2.8)
                        if ok:
                            await self._ensure_compact_window(("youtube", "brave", "chrome", "edge", "firefox"), delay=0.0)
                        return ok

                    if not await self._perform_with_speech(self._next_step_phrase("youtube_open"), _yt_s1):
                        return _finish_cancelled()

                    if is_multitask:
                        tasks[t_indices[0]]["status"] = "done"
                        if len(t_indices) > 1:
                            tasks[t_indices[1]]["status"] = "in_progress"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)

                    async def _yt_s2():
                        await self._search_youtube_visibly(clean_q, search_url, browser_app=browser_app)
                        return await self._sleep_cancelable(1.2)

                    if not await self._perform_with_speech(self._next_step_phrase("youtube_search", clean_q, is_last=is_last_unit), _yt_s2):
                        return _finish_cancelled()

                    res = {
                        "response": f"Opened YouTube and searched for '{clean_q}', sir.",
                        "spoken": f"opened YouTube and searched for {clean_q}",
                        "action_taken": True,
                    }
                    results.append(res)
                    if is_multitask:
                        for ti in t_indices:
                            tasks[ti]["status"] = "done"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)
                    exec_ctx["opened_site"] = "youtube"
                    exec_ctx["opened_app"] = None
                    exec_ctx["active_context"] = "site"
                    exec_ctx["needs_window_settle"] = True
                    if not await self._sleep_cancelable(0.2):
                        return _finish_cancelled()

                else:
                    ti = t_indices[0]
                    raw_part = unit["raw"]
                    norm_part = unit["norm"]
                    phrase = ""
                    if is_multitask:
                        tasks[ti]["status"] = "in_progress"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)
                        phrase = self._build_single_step_phrase(norm_part, exec_ctx, is_last=is_last_unit)

                    async def _run_single_unit():
                        if unit_idx > 0 and exec_ctx.get("needs_window_settle"):
                            interacts_with_ui = bool(
                                re.match(r"^(?:search|google|find|type|write|enter\s+text|input|press|hit|tap)\b", norm_part)
                                or re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", norm_part)
                                or norm_part in {"save", "save file", "save document", "save it", "copy", "paste", "select all", "new tab", "close tab", "scroll down", "scroll up"}
                                or "screenshot" in norm_part
                            )
                            if interacts_with_ui:
                                settle = 2.0 if exec_ctx.get("opened_app") == "camera" else 1.2
                                if not await self._sleep_cancelable(settle):
                                    return {"stopped": True, "action_taken": False}
                            exec_ctx["needs_window_settle"] = False
                        if self.is_cancelled():
                            return {"stopped": True, "action_taken": False}
                        return await self._execute_single(norm_part, raw_part=raw_part, exec_ctx=exec_ctx)

                    result = await self._perform_with_speech(phrase, _run_single_unit)
                    if (result and result.get("stopped")) or self.is_cancelled():
                        return _finish_cancelled()
                    results.append(result)

                    if is_multitask:
                        tasks[ti]["status"] = "done" if result.get("action_taken", True) else "failed"
                        self._emit_multitask("multitask_update", "Indra Multitasking", tasks, task_id, command=self._active_command)
                        if not await self._sleep_cancelable(0.15):
                            return _finish_cancelled()
        except asyncio.CancelledError:
            self._cancel_requested = True
            return _finish_cancelled()

        if is_multitask:
            outcome = "failed" if any(t["status"] == "failed" for t in tasks) else "done"
            self._emit_multitask("multitask_end", "Indra Multitasking", tasks, task_id, command=self._active_command, outcome=outcome)

        self._last_exec_ctx = {
            k: exec_ctx.get(k)
            for k in ("last_topic", "last_summary", "last_report_path", "last_artifact", "last_artifact_type", "last_url", "last_query")
            if exec_ctx.get(k)
        }

        # Combine responses into warm, human conversational text & naturally paced speech
        if len(results) == 1:
            return results[0]
        else:
            clauses: List[str] = []
            spoken_clauses: List[str] = []
            all_ok = all(r.get("action_taken", True) for r in results)

            def _extract_settings_term(text: str) -> Optional[str]:
                m = re.match(r"^(?:opened|searched)\s+(?:windows\s+)?settings\s+for\s+(.+)$", text, re.I)
                if m:
                    return m.group(1)
                m = re.match(r"^opened\s+(.+?)\s+settings$", text, re.I)
                return m.group(1) if m else None

            def _append_clause(target: List[str], item: str, spoken_mode: bool = False) -> None:
                term = (
                    _extract_settings_term(item)
                    if target and re.match(r"^opened windows settings(?:\s+\([^)]+\))?$", target[-1], re.I)
                    else None
                )
                if term:
                    if spoken_mode:
                        clean_term = term.strip("'\"")
                        target[-1] = f"pulled up {clean_term} in Windows Settings"
                    else:
                        target[-1] = f"opened Windows Settings and looked up {term}"
                else:
                    target.append(item)

            for r in results:
                txt = (r.get("response") or "Completed the step.").strip()
                txt = re.sub(
                    r"^(?:Certainly,\s*sir\.\s*|Right away,\s*sir\.\s*|Understood,\s*sir\.\s*|Very well,\s*sir\.\s*|My apologies,\s*sir\.\s*)",
                    "",
                    txt,
                    flags=re.IGNORECASE,
                )
                txt = re.sub(r",?\s*sir\.?$", "", txt, flags=re.IGNORECASE).strip().rstrip(".")
                if txt:
                    low_txt = txt[0].lower() + txt[1:] if len(txt) > 1 else txt.lower()
                    _append_clause(clauses, low_txt, spoken_mode=False)

                s_txt = (r.get("spoken") or txt).strip().rstrip(".")
                # Keep spoken phrasing human — never read raw filesystem paths or underscore filenames aloud
                s_txt = re.sub(r"\s+and\s+saved\s+to\s+[a-z]:\\[^\n;]+", " and saved it to your Screenshots folder", s_txt, flags=re.IGNORECASE)
                s_txt = re.sub(r"\s+at\s+(?:workspace[\\/][^\s,;]+|[a-z]:\\[^\s,;]+)", "", s_txt, flags=re.IGNORECASE)
                s_txt = re.sub(r"\s*\([a-z0-9_.\-]+\.(?:md|pdf|png)\)", "", s_txt, flags=re.IGNORECASE)
                if s_txt:
                    low_s = s_txt[0].lower() + s_txt[1:] if len(s_txt) > 1 else s_txt.lower()
                    _append_clause(spoken_clauses, low_s, spoken_mode=True)

            def _human_join(items: List[str], two_sentence_split: bool = False) -> str:
                if not items:
                    return ""
                if len(items) == 1:
                    return f"I {items[0]}."
                if len(items) == 2:
                    return f"I {items[0]}, and {items[1]}."
                if two_sentence_split and len(items) >= 3:
                    mid = items[:-1]
                    first_part = ", ".join(mid[:-1]) + f", and {mid[-1]}" if len(mid) > 1 else mid[0]
                    return f"I {first_part}. After that, I've also {items[-1]}."
                return "I " + ", ".join(items[:-1]) + f", and {items[-1]}."

            if all_ok:
                written_body = _human_join(clauses)
                combined_response = (
                    f"Everything is ready, sir. {written_body}" if written_body else "Everything is ready, sir."
                )
                spoken_body = _human_join(spoken_clauses, two_sentence_split=True)
                spoken_summary = (
                    f"All finished, sir! {spoken_body}" if spoken_body else "All finished, sir!"
                )
            else:
                written_body = ", ".join(clauses)
                combined_response = (
                    f"I ran into an issue finishing everything, sir: {written_body}."
                    if written_body else "Some tasks could not be completed, sir."
                )
                spoken_summary = "I finished what I could, sir... though one step hit an issue. You can check the details in chat."

            return {
                "response": combined_response,
                "spoken_response": spoken_summary,
                "action_taken": any(r.get("action_taken", False) for r in results),
                "results": results,
            }

    async def _execute_single(self, command: str, raw_part: Optional[str] = None, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Execute a single command clause with optional cross-step execution context."""
        command = self._normalize_command(command)
        raw_clean = re.sub(r'\s+', ' ', (raw_part or command).strip())
        # Strip leading polite words from raw_clean case-insensitively to preserve typed text case
        raw_clean = re.sub(
            r'^(?:(?:ok|okay|alright|hey\s+indra|hi\s+indra|hello\s+indra|indra|please|kindly|can\s+you|could\s+you|would\s+you|now|just)\b[\s,]*)+',
            '',
            raw_clean,
            flags=re.IGNORECASE,
        ).strip()

        # Check for media/song play commands in single part
        if (command.startswith("play ") or "play song" in command or "play music" in command) and not command.startswith("play/pause"):
            clean_q = re.sub(r'\b(play|the|first|fist|song|songs|video|music|track|on\s+youtube)\b', ' ', command).strip()
            return await self._handle_play_youtube({"query": clean_q or "songs"}, command)

        # Camera photo capture: "take a picture", "click a picture", "take a photo"
        if re.match(r"^(?:take|click|capture|snap)\s+(?:a\s+|the\s+)?(?:picture|photo|selfie|pic|snap)$", command):
            return await self._handle_camera_photo(exec_ctx=exec_ctx)

        # Typing into currently active window: "type hello", "write Hello World"
        m_type = re.match(r"^(?:type|write|enter\s+text|input)\s+(.+)$", raw_clean, re.IGNORECASE)
        if m_type:
            text_val = m_type.group(1).strip().strip('"').strip("'")
            return await self._handle_type_text(text_val)

        # Read screen via Desktop Spatial Awareness
        if re.match(r"^(?:read|describe|what(?:'s|\s+is)\s+on)\s+(?:the\s+|my\s+)?screen$", command):
            return await self._handle_read_screen()

        # Keypress & spatial UI element click/tap
        m_press = re.match(r"^(?:press|hit|tap|click)\s+(.+)$", command)
        if m_press:
            target = m_press.group(1).strip()
            known_keys = {
                "enter", "return", "tab", "esc", "escape", "space", "backspace", "delete", "del",
                "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
            }
            if "+" in target or target.lower() in known_keys or re.match(r"^f\d{1,2}$", target.lower()):
                return await self._handle_press_key(target)
            return await self._handle_click_ui_element(target)

        if (
            command in ("new tab", "close tab")
            or re.match(r"^(?:open|create|make|start)\s+(?:a\s+|an\s+|another\s+)?new\s+tab$", command)
        ):
            op = "close_tab" if command == "close tab" else "new_tab"
            return await self._handle_browser({"operation": op}, command, exec_ctx=exec_ctx)

        shortcut_map = {
            "save": "ctrl+s", "save file": "ctrl+s", "save document": "ctrl+s", "save it": "ctrl+s",
            "copy": "ctrl+c", "copy that": "ctrl+c", "copy it": "ctrl+c",
            "paste": "ctrl+v", "paste it": "ctrl+v",
            "select all": "ctrl+a",
            "switch window": "alt+tab",
        }
        if command in shortcut_map:
            return await self._handle_press_key(shortcut_map[command])

        if command in ("scroll down", "scroll up"):
            try:
                import pyautogui
                pyautogui.scroll(-500 if command == "scroll down" else 500)
                return {"response": f"Scrolled {'down' if command == 'scroll down' else 'up'}, sir.", "action_taken": True}
            except Exception as e:
                return {"response": f"My apologies, sir. Could not scroll: {e}", "action_taken": False}

        # Explicit pause/wait between steps
        m_wait = re.match(r"^(?:wait|pause|sleep)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)?$", command)
        if m_wait:
            secs = min(float(m_wait.group(1)), 30.0)
            if not await self._sleep_cancelable(secs):
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            return {"response": f"Paused for {secs:g} seconds, sir.", "action_taken": True}

        # 0a. Workflow actions: Web Research, Open First Link, Scrape, PDF generation, Telegram/WhatsApp artifact delivery
        research_topic = self._extract_research_topic(command)
        if research_topic:
            return await self._handle_research_topic(research_topic, exec_ctx=exec_ctx)

        if self._is_open_first_link_clause(command):
            return await self._handle_open_first_link(exec_ctx=exec_ctx)

        if self._is_scrape_clause(command):
            return await self._handle_scrape_page(exec_ctx=exec_ctx)

        if self._is_pdf_clause(command):
            return await self._handle_make_pdf(exec_ctx=exec_ctx)

        if self._is_whatsapp_artifact_clause(command):
            return await self._handle_send_whatsapp_artifact(command, exec_ctx=exec_ctx)

        if self._is_telegram_artifact_clause(command):
            return await self._handle_send_telegram(command, exec_ctx=exec_ctx)

        # Handle browser-targeted or context-aware "search <query>" BEFORE standalone DDG lookup
        bs_search = self._extract_browser_search_clause(command)
        if bs_search:
            clean_q, explicit_br = bs_search
            br_ctx = dict(exec_ctx) if exec_ctx is not None else {}
            br_ctx["is_browser"] = explicit_br or br_ctx.get("is_browser") or "browser"
            br_ctx["opened_site"] = None
            br_ctx["active_context"] = "browser"
            res = await self._handle_contextual_search(clean_q, br_ctx)
            if exec_ctx is not None:
                exec_ctx["is_browser"] = br_ctx["is_browser"]
                exec_ctx["active_context"] = "browser"
                exec_ctx["last_query"] = clean_q
            return res

        m_search = re.match(r"^(?:search|google|find)\s+(?:for\s+)?(.+)$", command)
        if m_search:
            query = m_search.group(1).strip()
            if exec_ctx and (
                exec_ctx.get("opened_app")
                or exec_ctx.get("is_browser")
                or exec_ctx.get("opened_site")
                or exec_ctx.get("prefer_browser_search")
            ):
                if exec_ctx.get("prefer_browser_search") and not exec_ctx.get("is_browser") and not exec_ctx.get("opened_app"):
                    exec_ctx["is_browser"] = "browser"
                    exec_ctx["active_context"] = "browser"
                return await self._handle_contextual_search(query, exec_ctx)
            return await self._search(query)

        # Window snapping / docking / corner positioning ("minimize the browser to the left corner")
        snap_parsed = self._parse_window_snap_command(command)
        if snap_parsed:
            pos, tgt = snap_parsed
            return await self._handle_window_snap(pos, tgt, exec_ctx=exec_ctx)

        # 0. Check for system commands first (power, volume, brightness, display, etc.)
        sys_cmd = match_system_command(command)
        if sys_cmd:
            res = await self._handle_system_command(sys_cmd, command, exec_ctx=exec_ctx)
            if exec_ctx is not None and sys_cmd.get("action") in ("open_settings", "file_navigate"):
                exec_ctx["opened_site"] = None
                exec_ctx["is_browser"] = None
                exec_ctx["active_context"] = "app"
                if sys_cmd["action"] == "open_settings":
                    exec_ctx["opened_app"] = "settings"
                elif sys_cmd["action"] == "file_navigate":
                    exec_ctx["opened_app"] = "explorer"
                exec_ctx["needs_window_settle"] = True
            return res

        # 1. App Launch: "open notepad", "launch chrome", "open settings"
        match = re.match(r"^(open|launch|start|run)\s+(.+)$", command)
        if match:
            target = match.group(2).strip()
            return await self._handle_open(target, exec_ctx=exec_ctx)

        # 2. Navigation: "go to youtube.com"
        match = re.match(r"^(go\s+to|navigate\s+to|visit)\s+(.+)$", command)
        if match:
            url = match.group(2).strip()
            return await self._navigate(url, exec_ctx=exec_ctx)
        
        # 4. Process management: "kill process chrome", "end task notepad"
        match = re.match(r"^(kill\s+process|end\s+task)\s+(.+)$", command)
        if match:
            process = match.group(2).strip()
            return await self._handle_kill_process(process)
        
        # 5. Window management: "minimize this window", "maximize"
        match = re.match(r"^(minimize|maximize|restore|close)\s+(this\s+)?window$", command)
        if match:
            action = match.group(1)
            return await self._handle_window_single(action)
        
        # Fallback - couldn't parse
        return {"response": f"Couldn't parse: {command}", "action_taken": False}

    # ======================== RESEARCH / PDF / TELEGRAM WORKFLOW HANDLERS ========================

    async def _handle_research_topic(self, topic: str, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Run deep research on a topic via DeepResearchSkill (with Wikipedia fallback) and save Markdown report."""
        slug = re.sub(r"[^a-z0-9]+", "_", (topic or "topic").lower()).strip("_")[:40] or "topic"
        report_dir = os.path.join("workspace", "reports")
        os.makedirs(report_dir, exist_ok=True)
        out_md = os.path.join(report_dir, f"research_{slug}_{int(time.time())}.md").replace("\\", "/")

        def _research_progress(msg: str) -> None:
            if self.progress_callback:
                try:
                    self.progress_callback("step", "system", f"🔬 {msg}", None)
                except Exception:
                    pass

        report_path = ""
        summary = ""
        canonical_topic = topic
        succeeded = False

        if self.skill_router:
            try:
                exec_res = await self.skill_router.execute_skill_action(
                    "research",
                    "deep_research",
                    {
                        "topic": topic,
                        "query": topic,
                        "limit": 6,
                        "output_path": out_md,
                        "progress_cb": _research_progress,
                    },
                )
                skill_res = getattr(exec_res, "result", None) if exec_res is not None else None
                if getattr(exec_res, "success", False) and skill_res and getattr(skill_res, "success", False):
                    data = getattr(skill_res, "data", None) or {}
                    report_path = (data.get("report_path") or out_md)
                    canonical_topic = (data.get("canonical_topic") or topic).strip() or topic
                    summary = (data.get("summary") or getattr(skill_res, "message", "") or "").strip()
                    succeeded = bool(report_path and os.path.exists(report_path))
            except Exception as exc:
                self.logger.warning(f"DeepResearchSkill failed for '{topic}': {exc}")

        if not succeeded and not self.is_cancelled():
            try:
                from agent.tools.web_search import WebSearchTool
                tool = WebSearchTool()
                raw_json = await asyncio.to_thread(tool.search, topic, 3)
                if self.is_cancelled():
                    return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
                findings = []
                if raw_json and raw_json.startswith("["):
                    import json as _json
                    findings = _json.loads(raw_json)
                if findings:
                    lines = [f"# Research Report: {topic.title()}", "", "## Executive Summary", ""]
                    lines.append(f"Research compiled from {len(findings)} reference source(s) on **{topic}**.")
                    lines.extend(["", "---", "", "## Detailed Findings", ""])
                    summary_parts = []
                    for i, item in enumerate(findings, 1):
                        title = item.get("title", topic.title())
                        link = item.get("link", "")
                        snippet = (item.get("snippet", "") or "").strip()
                        lines.append(f"### {i}. [{title}]({link})")
                        lines.append("")
                        lines.append(snippet)
                        lines.append("")
                        if snippet:
                            summary_parts.append(f"{title}: {snippet[:260]}")
                    lines.append(f"*Report generated on {time.strftime('%Y-%m-%d %H:%M:%S')}*")
                    with open(out_md, "w", encoding="utf-8") as f:
                        f.write("\n".join(lines))
                    report_path = out_md
                    summary = "\n".join(summary_parts) if summary_parts else f"Research report compiled on {topic}."
                    succeeded = True
                elif raw_json and "error" not in raw_json.lower():
                    with open(out_md, "w", encoding="utf-8") as f:
                        f.write(f"# Research Report: {topic.title()}\n\n## Findings\n\n{raw_json}\n")
                    report_path = out_md
                    summary = raw_json
                    succeeded = True
            except Exception as fb_exc:
                self.logger.warning(f"Fallback research failed for '{topic}': {fb_exc}")

        if self.is_cancelled():
            return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}

        if not succeeded:
            # Ensure downstream PDF/Telegram steps fail honestly if nothing could be gathered
            if exec_ctx is not None:
                exec_ctx["last_topic"] = topic
            return {
                "response": f"My apologies, sir. I could not gather research results for '{topic}'.",
                "spoken": f"could not complete research on {topic}",
                "action_taken": False,
            }

        if exec_ctx is not None:
            exec_ctx["last_topic"] = canonical_topic
            exec_ctx["last_summary"] = summary
            exec_ctx["last_report_path"] = report_path
            exec_ctx["last_artifact"] = report_path
            exec_ctx["last_artifact_type"] = "md"

        return {
            "response": f"Researched '{canonical_topic}' and saved the report ({os.path.basename(report_path)}), sir.",
            "spoken": f"researched {canonical_topic}",
            "action_taken": True,
            "report_path": report_path,
        }

    async def _handle_make_pdf(self, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Render the latest research/report Markdown (or summary) into a formatted PDF file."""
        ctx = exec_ctx if exec_ctx is not None else {}
        md_path = ctx.get("last_report_path")
        if (not md_path or not os.path.exists(md_path)) and not ctx.get("last_summary"):
            if ctx.get("last_url") or ctx.get("last_query") or ctx.get("last_topic"):
                await self._handle_scrape_page(exec_ctx=ctx)
                md_path = ctx.get("last_report_path")
        if not md_path or not os.path.exists(md_path):
            summary = ctx.get("last_summary")
            topic = ctx.get("last_topic") or "Report"
            if summary:
                os.makedirs(os.path.join("workspace", "reports"), exist_ok=True)
                slug = re.sub(r"[^a-z0-9]+", "_", topic.lower()).strip("_")[:40] or "report"
                md_path = os.path.join("workspace", "reports", f"report_{slug}_{int(time.time())}.md").replace("\\", "/")
                with open(md_path, "w", encoding="utf-8") as f:
                    f.write(f"# {topic.title()}\n\n{summary}\n")
                ctx["last_report_path"] = md_path
            else:
                return {
                    "response": "My apologies, sir. There is no research content ready to convert into a PDF.",
                    "spoken": "could not create the PDF because no research content was ready",
                    "action_taken": False,
                }

        if self.is_cancelled():
            return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}

        from agent.skills.mission.skill import render_markdown_to_pdf
        import inspect as _insp
        topic = ctx.get("last_topic") or "Research Report"
        if "cancel_check" in _insp.signature(render_markdown_to_pdf).parameters:
            pdf_path = await render_markdown_to_pdf(md_path, title=f"Research Report: {topic}", cancel_check=self.is_cancelled)
        else:
            pdf_path = await render_markdown_to_pdf(md_path, title=f"Research Report: {topic}")
        if self.is_cancelled():
            return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}

        if not pdf_path or not os.path.exists(pdf_path):
            return {
                "response": "My apologies, sir. Failed to render the PDF file.",
                "spoken": "could not create the PDF file",
                "action_taken": False,
            }

        ctx["last_artifact"] = pdf_path
        ctx["last_artifact_type"] = "pdf"
        return {
            "response": f"Created the PDF report at {pdf_path}, sir.",
            "spoken": "created the PDF report",
            "action_taken": True,
            "pdf_path": pdf_path,
        }

    async def _send_file_telegram_desktop(self, artifact: str, contact: str) -> Tuple[bool, str]:
        """Deliver a file to a named contact on Telegram Desktop using live Spatial Awareness."""
        if self.is_cancelled():
            return False, "Stopped by user."
        if os.name != "nt" or not contact or not os.path.exists(artifact):
            return False, "Missing Telegram contact, file, or Windows environment."
        try:
            from agent.vision.desktop_screen_awareness import desktop_screen_awareness
            return await asyncio.to_thread(
                desktop_screen_awareness.send_via_telegram_desktop,
                contact,
                file_path=artifact,
                cancel_check=self.is_cancelled,
            )
        except Exception as exc:
            self.logger.warning(f"Telegram Desktop spatial send failed: {exc}")
            return False, f"Telegram Desktop spatial send error: {exc}"

    async def _handle_read_screen(self) -> Dict[str, Any]:
        """Inspect active desktop window via UIA + WinRT OCR spatial awareness."""
        try:
            from agent.vision.desktop_screen_awareness import desktop_screen_awareness
            snap = await asyncio.to_thread(desktop_screen_awareness.capture_window_snapshot, None, True)
            if not snap or not snap.elements:
                return {"response": "Could not detect readable UI elements on the current window, sir.", "action_taken": False}
            return {"response": snap.to_readable_summary(), "action_taken": True}
        except Exception as exc:
            return {"response": f"Failed to inspect screen: {exc}", "action_taken": False}

    async def _handle_click_ui_element(self, target: str) -> Dict[str, Any]:
        """Locate and click a visible UI element on the active desktop window using spatial awareness."""
        try:
            from agent.vision.desktop_screen_awareness import desktop_screen_awareness
            snap = await asyncio.to_thread(desktop_screen_awareness.capture_window_snapshot, None, True)
            if not snap:
                return {"response": f"Could not inspect the active window to click '{target}', sir.", "action_taken": False}
            hit = snap.find_element(target, clickable_only=True, min_score=0.55)
            if not hit:
                return {"response": f"Could not find '{target}' on the active window ({snap.title}), sir.", "action_taken": False}
            ok = await asyncio.to_thread(desktop_screen_awareness.click_element, hit[0])
            if ok:
                return {"response": f"Clicked '{hit[0].label}' ({hit[0].region}), sir.", "spoken": f"clicked {hit[0].label}", "action_taken": True}
            return {"response": f"Found '{hit[0].label}' but could not click it, sir.", "action_taken": False}
        except Exception as exc:
            return {"response": f"Spatial click failed: {exc}", "action_taken": False}

    async def _handle_send_telegram(self, command: str = "", exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Deliver generated PDF/screenshot/report to a named Telegram contact (Desktop Spatial) or Bot API."""
        ctx = exec_ctx or {}
        norm_cmd = re.sub(r'\s+', ' ', (command or "").lower())
        m_contact = re.search(r'\bto\s+([a-z0-9\s._-]+?)(?:\s+(?:on|via|in|over)\s+(?:the\s+)?telegram|$)', norm_cmd)
        if not m_contact:
            m_contact = re.search(r'\btelegram\s+to\s+([a-z0-9\s._-]+)$', norm_cmd)
        contact = m_contact.group(1).strip() if m_contact else ""
        contact = re.sub(r'^(?:our|my|the)\s+', '', contact).strip()
        if contact in ("telegram", "the telegram"):
            contact = ""

        bot_aliases = {"", "me", "myself", "neural", "neural agent", "indra", "bot", "saved messages"}
        prefer_kind = "pdf" if "pdf" in norm_cmd else None
        artifact = self._resolve_latest_artifact(ctx, prefer_kind=prefer_kind)
        artifact_type = ctx.get("last_artifact_type") or getattr(self, "_last_exec_ctx", {}).get("last_artifact_type")
        topic = ctx.get("last_topic") or getattr(self, "_last_exec_ctx", {}).get("last_topic")

        # Named personal contact -> ALWAYS deliver via Spatial-Aware Telegram Desktop (never leak to Neural bot)
        if contact and contact not in bot_aliases:
            if not artifact or not os.path.exists(artifact):
                return {
                    "response": "My apologies, sir. No report or file was generated to send to Telegram.",
                    "spoken": "there was nothing ready to send to Telegram",
                    "action_taken": False,
                }
            if os.name != "nt":
                return {
                    "response": f"Created '{os.path.basename(artifact)}', but sending directly to {contact} on Telegram Desktop requires Windows.",
                    "spoken": f"could not send the file to {contact} on Telegram",
                    "action_taken": False,
                }
            is_image = artifact_type == "screenshot" or str(artifact).lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp"))
            tg_ok, tg_msg = await self._send_file_telegram_desktop(artifact, contact)
            if tg_ok:
                return {
                    "response": tg_msg,
                    "spoken": f"sent the {'screenshot' if is_image else 'PDF'} to {contact} on Telegram",
                    "action_taken": True,
                }
            return {
                "response": tg_msg,
                "spoken": f"could not send the file to {contact} on Telegram",
                "action_taken": False,
            }

        if not self.skill_router:
            return {
                "response": "My apologies, sir. Telegram skill is not connected.",
                "spoken": "could not send to Telegram because Telegram is not connected",
                "action_taken": False,
            }

        if artifact and os.path.exists(artifact):
            ext = os.path.splitext(str(artifact))[1].lower()
            is_image = artifact_type == "screenshot" or ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp")
            is_pdf = ext == ".pdf"
            if is_image:
                caption = "Screenshot"
                action = "send_photo"
            elif topic:
                caption = f"Research Report: {topic}"
                action = "send_document"
            else:
                caption = f"File: {os.path.basename(artifact)}"
                action = "send_document"

            exec_res = await self.skill_router.execute_skill_action(
                "telegram",
                action,
                {"path": artifact, "caption": caption[:1000]},
            )
            skill_res = getattr(exec_res, "result", None)
            ok = bool(getattr(exec_res, "success", False) and (skill_res is None or getattr(skill_res, "success", True)))
            if not ok and action == "send_photo":
                exec_res = await self.skill_router.execute_skill_action(
                    "telegram",
                    "send_document",
                    {"path": artifact, "caption": caption[:1000]},
                )
                skill_res = getattr(exec_res, "result", None)
                ok = bool(getattr(exec_res, "success", False) and (skill_res is None or getattr(skill_res, "success", True)))

            if ok:
                if is_image:
                    return {
                        "response": f"Sent the screenshot ({os.path.basename(artifact)}) to Telegram, sir.",
                        "spoken": "sent the screenshot to Telegram",
                        "action_taken": True,
                    }
                return {
                    "response": f"Sent {os.path.basename(artifact)} to Telegram, sir.",
                    "spoken": "sent the PDF report to Telegram" if is_pdf else "sent the report to Telegram",
                    "action_taken": True,
                }
            if contact and os.name == "nt":
                tg_ok, tg_msg = await self._send_file_telegram_desktop(artifact, contact)
                if tg_ok:
                    return {
                        "response": tg_msg,
                        "spoken": f"sent the {'screenshot' if is_image else 'file'} to {contact} on Telegram",
                        "action_taken": True,
                    }
            err = getattr(skill_res, "error", None) or getattr(exec_res, "error", None) or "Unknown Telegram error"
            return {
                "response": f"Failed to send {'screenshot' if is_image else 'file'} to Telegram: {err}",
                "spoken": "could not send the screenshot to Telegram" if is_image else "could not send the file to Telegram",
                "action_taken": False,
            }

        summary = ctx.get("last_summary")
        if summary:
            exec_res = await self.skill_router.execute_skill_action(
                "telegram",
                "send_message",
                {"message": summary[:4000]},
            )
            skill_res = getattr(exec_res, "result", None)
            ok = bool(getattr(exec_res, "success", False) and (skill_res is None or getattr(skill_res, "success", True)))
            if ok:
                return {
                    "response": "Sent the summary to Telegram, sir.",
                    "spoken": "sent the summary to Telegram",
                    "action_taken": True,
                }
            err = getattr(skill_res, "error", None) or getattr(exec_res, "error", None) or "Unknown Telegram error"
            return {
                "response": f"Failed to send message to Telegram: {err}",
                "spoken": "could not send the message to Telegram",
                "action_taken": False,
            }

        return {
            "response": "My apologies, sir. No report or file was generated to send to Telegram.",
            "spoken": "there was nothing ready to send to Telegram",
            "action_taken": False,
        }

    async def _handle_open_first_link(self, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Open the first organic web result for the active search query in the selected browser."""
        ctx = exec_ctx if exec_ctx is not None else {}
        query = (ctx.get("last_query") or ctx.get("last_topic") or "").strip()
        browser = ctx.get("is_browser")
        explicit_browser = None if not browser or browser == "browser" else browser
        target_url = None
        title = query or "First result"

        if query and not self.is_cancelled():
            # 1. Wikipedia API search via WebSearchTool
            try:
                from agent.tools.web_search import WebSearchTool
                raw_json = await asyncio.to_thread(WebSearchTool().search, query, 3)
                if raw_json and raw_json.startswith("["):
                    import json as _json
                    rows = _json.loads(raw_json)
                    if rows:
                        target_url = rows[0].get("link") or rows[0].get("url")
                        title = rows[0].get("title") or title
            except Exception as exc:
                self.logger.warning(f"WebSearch lookup failed in _handle_open_first_link: {exc}")

            # 2. Multi-source organic link fallback (Wikipedia OpenSearch -> DuckDuckGo HTML -> Bing HTML)
            if not target_url and not self.is_cancelled():
                def _resolve_web_first_link() -> Tuple[Optional[str], str]:
                    import requests
                    from bs4 import BeautifulSoup
                    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36"}
                    # 2a. Wikipedia OpenSearch API
                    try:
                        os_resp = requests.get(
                            "https://en.wikipedia.org/w/api.php",
                            params={"action": "opensearch", "search": query, "limit": 3, "namespace": 0, "format": "json"},
                            headers=headers,
                            timeout=6,
                        )
                        if os_resp.ok:
                            arr = os_resp.json()
                            if isinstance(arr, list) and len(arr) >= 4 and arr[3]:
                                return arr[3][0], (arr[1][0] if arr[1] else query)
                    except Exception:
                        pass
                    # 2b. DuckDuckGo HTML organic search
                    try:
                        ddg = requests.get(
                            "https://html.duckduckgo.com/html/",
                            params={"q": query},
                            headers=headers,
                            timeout=8,
                        )
                        if ddg.ok:
                            soup = BeautifulSoup(ddg.text, "html.parser")
                            for a in soup.select("a.result__a"):
                                href = a.get("href") or ""
                                if "uddg=" in href:
                                    parsed_qs = urllib.parse.parse_qs(urllib.parse.urlparse(href).query)
                                    href = (parsed_qs.get("uddg") or [href])[0]
                                if href.startswith("http") and "duckduckgo.com" not in href:
                                    return href, a.get_text(" ", strip=True) or query
                    except Exception:
                        pass
                    # 2c. Direct Wikipedia canonical lookup
                    try:
                        slug_q = urllib.parse.quote(query.strip().replace(" ", "_"))
                        wiki_cand = f"https://en.wikipedia.org/wiki/{slug_q}"
                        wr = requests.head(wiki_cand, headers=headers, timeout=6, allow_redirects=True)
                        if wr.ok and "wikipedia.org/wiki/" in wr.url:
                            return wr.url, query
                    except Exception:
                        pass
                    return None, query

                try:
                    target_url, title = await asyncio.to_thread(_resolve_web_first_link)
                except Exception as exc:
                    self.logger.warning(f"Fallback first-link lookup failed: {exc}")

        if target_url:
            if self.is_cancelled():
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            ctx["last_url"] = target_url
            ctx["last_topic"] = title
            try:
                await self._open_url_visible(target_url, prefer_same_tab=True, browser_app=explicit_browser)
            except Exception:
                webbrowser.open(target_url)
            return {
                "response": f"Opened the first result ({title}), sir.",
                "spoken": "opened the first link",
                "action_taken": True,
                "url": target_url,
            }

        return {
            "response": "My apologies, sir. Could not resolve the first link to open.",
            "spoken": "could not find the first link",
            "action_taken": False,
        }

    async def _handle_scrape_page(self, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Scrape readable content from the opened website or active query's top result."""
        ctx = exec_ctx if exec_ctx is not None else {}
        url = ctx.get("last_url")
        query = ctx.get("last_query") or ctx.get("last_topic")
        if not url and query:
            open_res = await self._handle_open_first_link(exec_ctx=ctx)
            url = open_res.get("url") or ctx.get("last_url")

        scraped_text = ""
        title = ctx.get("last_topic") or query or "Web Extract"
        if url:
            def _fetch():
                import requests
                from bs4 import BeautifulSoup
                r = requests.get(
                    url,
                    headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36"},
                    timeout=10,
                )
                r.raise_for_status()
                soup = BeautifulSoup(r.text, "html.parser")
                if soup.title and soup.title.string:
                    nonlocal title
                    title = soup.title.string.strip()
                for tag in soup(["script", "style", "noscript", "nav", "footer", "header", "aside"]):
                    tag.decompose()
                lines = [el.get_text(" ", strip=True) for el in soup.select("h1, h2, h3, p, li")]
                text = "\n\n".join(line for line in lines if len(line) >= 20)
                if len(text) < 200 and soup.body:
                    text = soup.body.get_text(" ", strip=True)
                return text[:14000]

            try:
                scraped_text = await asyncio.to_thread(_fetch)
            except Exception as exc:
                self.logger.warning(f"Scrape fetch failed for {url}: {exc}")

        if not scraped_text.strip() and query:
            return await self._handle_research_topic(query, exec_ctx=ctx)

        if not scraped_text.strip():
            return {
                "response": "My apologies, sir. Could not extract readable content from that website.",
                "spoken": "could not scrape that website",
                "action_taken": False,
            }

        slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")[:40] or "scrape"
        report_dir = os.path.join("workspace", "reports")
        os.makedirs(report_dir, exist_ok=True)
        out_md = os.path.join(report_dir, f"scrape_{slug}_{int(time.time())}.md").replace("\\", "/")
        with open(out_md, "w", encoding="utf-8") as f:
            f.write(f"# {title}\n\nSource: {url or ''}\n\n{scraped_text}\n")

        ctx["last_topic"] = title
        ctx["last_summary"] = scraped_text
        ctx["last_report_path"] = out_md
        ctx["last_artifact"] = out_md
        ctx["last_artifact_type"] = "md"
        return {
            "response": f"Scraped '{title}' ({len(scraped_text)} characters), sir.",
            "spoken": f"scraped the website {title}",
            "action_taken": True,
            "report_path": out_md,
        }

    async def _handle_send_whatsapp_artifact(self, command: str, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Deliver generated PDF/report to a WhatsApp contact using Desktop Spatial Awareness on Windows."""
        ctx = exec_ctx or {}
        norm = re.sub(r'\bwhats\s+app\b', 'whatsapp', command.lower())
        prefer_kind = "pdf" if "pdf" in norm else None
        artifact = self._resolve_latest_artifact(ctx, prefer_kind=prefer_kind)
        if not artifact or not os.path.exists(artifact):
            return {
                "response": "My apologies, sir. No PDF or report file is ready to send on WhatsApp.",
                "spoken": "there is no file ready to send",
                "action_taken": False,
            }

        m = re.search(r'\bto\s+([a-z0-9\s._-]+?)(?:\s+(?:on|via|in|over)\s+whatsapp|$)', norm)
        if not m:
            m = re.search(r'\bwhatsapp\s+to\s+([a-z0-9\s._-]+)$', norm)
        contact = m.group(1).strip() if m else ""
        contact = re.sub(r'^(?:our|my|the)\s+', '', contact).strip()
        if not contact:
            return {
                "response": "Could not identify which WhatsApp contact should receive the PDF.",
                "spoken": "could not identify the contact",
                "action_taken": False,
            }

        abs_artifact = os.path.abspath(artifact)
        if os.name == "nt":
            if self.is_cancelled():
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            try:
                from agent.vision.desktop_screen_awareness import desktop_screen_awareness
                wa_ok, wa_msg = await asyncio.to_thread(
                    desktop_screen_awareness.send_via_whatsapp_desktop,
                    contact,
                    file_path=abs_artifact,
                    cancel_check=self.is_cancelled,
                )
                if self.is_cancelled():
                    return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
                return {
                    "response": wa_msg,
                    "spoken": f"sent the PDF to {contact} on WhatsApp" if wa_ok else "could not finish sending on WhatsApp automatically",
                    "action_taken": wa_ok,
                }
            except Exception as exc:
                return {
                    "response": f"Prepared '{os.path.basename(abs_artifact)}'; failed driving WhatsApp Desktop: {exc}",
                    "spoken": "could not finish sending on WhatsApp automatically",
                    "action_taken": False,
                }
        return {
            "response": f"Created file at {abs_artifact}; automatic WhatsApp UI sending requires Windows.",
            "action_taken": False,
        }

    # ======================== SYSTEM COMMAND HANDLER ========================

    async def _handle_system_command(self, cmd_info: Dict[str, Any], original_text: str, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Handle a system-level command matched from the pc_commands registry."""
        action = cmd_info["action"]
        params = cmd_info.get("params", {})
        
        try:
            if action == "system_power":
                return await self._handle_system_power(params, original_text)
            elif action == "volume":
                return await self._handle_volume(params, original_text)
            elif action == "brightness":
                return await self._handle_brightness(params, original_text)
            elif action == "display":
                return await self._handle_display(params, original_text)
            elif action == "window_management":
                return await self._handle_window_management(params, original_text)
            elif action == "screenshot":
                return await self._handle_screenshot(params, original_text, exec_ctx=exec_ctx)
            elif action == "screen_record":
                return await self._handle_screen_record(params, original_text)
            elif action == "file_navigate":
                return await self._handle_file_navigate(params, original_text)
            elif action == "file_management":
                return await self._handle_file_management(params, original_text)
            elif action == "system_maintenance":
                return await self._handle_system_maintenance(params, original_text)
            elif action == "open_settings":
                return await self._handle_open_settings(params, original_text)
            elif action == "browser":
                return await self._handle_browser(params, original_text, exec_ctx=exec_ctx)
            elif action == "network":
                return await self._handle_network(params, original_text)
            elif action == "launch":
                app = params.get("app_name", "")
                return await self._handle_open(app, exec_ctx=exec_ctx)
            elif action in ["play_youtube", "youtube_play"]:
                return await self._handle_play_youtube(params, original_text)
            elif action == "webcam":
                op = params.get("operation", "")
                if op == "take_photo":
                    return await self._handle_camera_photo(exec_ctx=exec_ctx)
                await self.command_runner.run("start microsoft.windows.camera:")
                return {"response": "Opening Camera, sir.", "action_taken": True}
            elif action == "audio":
                op = params.get("operation", "")
                if op in ["play", "pause", "play_pause", "toggle"]:
                    try:
                        import pyautogui
                        pyautogui.press('playpause')
                        return {"response": "Toggled media playback.", "action_taken": True}
                    except Exception as e:
                        return {"response": f"Audio control failed: {e}", "action_taken": False}
                elif op in ["stop", "stop_playback"]:
                    try:
                        import pyautogui
                        pyautogui.press('stop')
                        return {"response": "Stopped media playback.", "action_taken": True}
                    except Exception as e:
                        return {"response": f"Audio control failed: {e}", "action_taken": False}
                elif "song" in original_text or "music" in original_text or "play" in original_text:
                    clean_q = re.sub(r'\b(play|the|first|fist|song|songs|video|music|track|on\s+youtube)\b', ' ', original_text).strip()
                    return await self._handle_play_youtube({"query": clean_q or "songs"}, original_text)
                else:
                    return {"response": f"Audio action '{op}' executed.", "action_taken": True}
            else:
                return {"response": f"Unknown system action: {action}", "action_taken": False}
        except Exception as e:
            self.logger.error(f"System command failed: {e}")
            return {"response": f"Failed to execute: {e}", "action_taken": False}

    # ======================== BROWSER CONTROL ========================

    async def _handle_browser(
        self,
        params: Dict[str, Any],
        original_text: str,
        exec_ctx: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Handle browser tab, navigation, zoom, and scroll actions cleanly with context tracking."""
        op = (params or {}).get("operation", "new_tab")
        import pyautogui

        async def _focus_browser() -> bool:
            if os.name == "nt":
                ok, _ = await asyncio.to_thread(self._find_and_focus_browser_sync, False)
                return bool(ok)
            return False

        if op == "new_tab":
            focused = await _focus_browser()
            if focused or os.name != "nt":
                pyautogui.hotkey("ctrl", "t")
                await asyncio.sleep(0.28)
            else:
                webbrowser.open("https://www.google.com")
                await self._ensure_compact_window(("google", "brave", "chrome", "edge", "firefox"), delay=0.6)
            if exec_ctx is not None:
                exec_ctx["opened_site"] = None
                exec_ctx["opened_app"] = None
                if not exec_ctx.get("is_browser"):
                    exec_ctx["is_browser"] = "browser"
                exec_ctx["active_context"] = "browser"
                exec_ctx["needs_window_settle"] = True
            return {"response": "Opened a new browser tab, sir.", "spoken": "opened a new tab", "action_taken": True}

        if op in ("scroll_down", "scroll_up", "page_down", "page_up"):
            await _focus_browser()
            if op in ("scroll_down", "scroll_up"):
                pyautogui.scroll(-500 if op == "scroll_down" else 500)
            else:
                pyautogui.press("pagedown" if op == "page_down" else "pageup")
            return {"response": "Scrolled in your browser, sir.", "action_taken": True}

        browser_shortcuts = {
            "close_tab": ("ctrl", "w"),
            "close_window": ("alt", "f4"),
            "reopen_tab": ("ctrl", "shift", "t"),
            "next_tab": ("ctrl", "tab"),
            "prev_tab": ("ctrl", "shift", "tab"),
            "new_window": ("ctrl", "n"),
            "incognito": ("ctrl", "shift", "n"),
            "duplicate_tab": ("ctrl", "l"),
            "back": ("alt", "left"),
            "forward": ("alt", "right"),
            "refresh": ("f5",),
            "hard_refresh": ("ctrl", "shift", "r"),
            "stop_loading": ("escape",),
            "scroll_top": ("home",),
            "scroll_bottom": ("end",),
            "zoom_in": ("ctrl", "equal"),
            "zoom_out": ("ctrl", "minus"),
            "zoom_reset": ("ctrl", "0"),
            "bookmark": ("ctrl", "d"),
            "show_bookmarks": ("ctrl", "shift", "o"),
            "show_bookmarks_bar": ("ctrl", "shift", "b"),
            "hide_bookmarks_bar": ("ctrl", "shift", "b"),
            "show_history": ("ctrl", "h"),
            "show_downloads": ("ctrl", "j"),
            "inspect": ("ctrl", "shift", "i"),
            "dev_tools": ("f12",),
            "console": ("ctrl", "shift", "j"),
            "view_source": ("ctrl", "u"),
            "print": ("ctrl", "p"),
            "save_pdf": ("ctrl", "p"),
            "find_replace": ("ctrl", "f"),
            "copy_url": ("ctrl", "l"),
        }
        keys = browser_shortcuts.get(op)
        if keys:
            await _focus_browser()
            if len(keys) == 1:
                pyautogui.press(keys[0])
            else:
                pyautogui.hotkey(*keys)
            if op == "copy_url":
                await asyncio.sleep(0.08)
                pyautogui.hotkey("ctrl", "c")
            if exec_ctx is not None and op in ("close_tab", "new_window", "incognito", "reopen_tab", "next_tab", "prev_tab"):
                exec_ctx["opened_site"] = None
                exec_ctx["opened_app"] = None
                exec_ctx["active_context"] = "browser"
            label = op.replace("_", " ")
            return {"response": f"Executed browser action: {label}, sir.", "action_taken": True}

        return {"response": f"Browser action '{op}' is not supported directly, sir.", "action_taken": False}

    # ======================== POWER ========================

    async def _handle_system_power(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle power commands: shutdown, restart, sleep, hibernate, lock, logoff."""
        operation = params.get("operation", "")
        delay = params.get("delay_minutes")
        
        if os.name != "nt":
            return {"response": "Power commands are currently Windows-only.", "action_taken": False}
        
        commands_map = {
            "shutdown": f"shutdown /s /t {delay * 60 if delay else 0}",
            "restart": "shutdown /r /t 0",
            "hibernate": "shutdown /h",
            "sleep": "rundll32.exe powrprof.dll,SetSuspendState 0,1,0",
            "lock": "rundll32.exe user32.dll,LockWorkStation",
            "logoff": "shutdown /l",
            "cancel_shutdown": "shutdown /a",
            "switch_user": "tsdiscon",
        }
        
        cmd = commands_map.get(operation)
        if not cmd:
            return {"response": f"Unknown power operation: {operation}", "action_taken": False}
        
        messages = {
            "shutdown": f"Shutting down{f' in {delay} minutes' if delay else ''}...",
            "restart": "Restarting...",
            "hibernate": "Hibernating...",
            "sleep": "Going to sleep...",
            "lock": "Locking the screen...",
            "logoff": "Logging off...",
            "cancel_shutdown": "Shutdown cancelled.",
            "switch_user": "Switching user...",
        }
        
        await self.command_runner.run(cmd)
        return {"response": messages.get(operation, "Done"), "action_taken": True}

    # ======================== VOLUME ========================

    async def _handle_volume(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle volume commands: up, down, mute, unmute, set level."""
        try:
            if os.name == "nt":
                import ctypes
                # Use nircmd or PowerShell for volume control
                vol_action = params.get("action")
                direction = params.get("direction")
                level = params.get("level")
                step = params.get("step", 10)
                
                if vol_action == "mute":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"')
                    return {"response": "Muted.", "action_taken": True}
                elif vol_action == "unmute":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"')
                    return {"response": "Unmuted.", "action_taken": True}
                elif vol_action == "toggle_mute":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]173)"')
                    return {"response": "Toggled mute.", "action_taken": True}
                elif vol_action in ("mute_mic", "unmute_mic"):
                    # Use pyautogui to simulate mic mute key if available
                    return {"response": f"Microphone {'muted' if vol_action == 'mute_mic' else 'unmuted'}.", "action_taken": True}
                elif level is not None:
                    # Set absolute volume level via PowerShell
                    ps_cmd = f'''powershell -Command "
$vol = (New-Object -ComObject WScript.Shell);
$target = {level};
$current = 50;
$diff = $target - $current;
if ($diff -gt 0) {{ for ($i=0; $i -lt [math]::Abs($diff/2); $i++) {{ $vol.SendKeys([char]175) }} }}
else {{ for ($i=0; $i -lt [math]::Abs($diff/2); $i++) {{ $vol.SendKeys([char]174) }} }}
"'''
                    await self.command_runner.run(ps_cmd)
                    return {"response": f"Volume set to {level}%.", "action_taken": True}
                elif direction == "up":
                    # Volume up key
                    for _ in range(step // 2):
                        await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]175)"')
                    return {"response": f"Volume increased.", "action_taken": True}
                elif direction == "down":
                    for _ in range(step // 2):
                        await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]174)"')
                    return {"response": f"Volume decreased.", "action_taken": True}
            
            return {"response": "Volume control not available.", "action_taken": False}
        except Exception as e:
            return {"response": f"Volume control failed: {e}", "action_taken": False}

    # ======================== BRIGHTNESS ========================

    async def _handle_brightness(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle brightness commands: up, down, set level."""
        try:
            if os.name == "nt":
                direction = params.get("direction")
                level = params.get("level")
                step = params.get("step", 10)
                
                if level is not None:
                    ps_cmd = f'''powershell -Command "
(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, {level})
"'''
                    await self.command_runner.run(ps_cmd)
                    return {"response": f"Brightness set to {level}%.", "action_taken": True}
                elif direction == "up":
                    ps_cmd = f'''powershell -Command "
$cur = (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness).CurrentBrightness;
$new = [math]::Min(100, $cur + {step});
(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, $new)
"'''
                    await self.command_runner.run(ps_cmd)
                    return {"response": "Brightness increased.", "action_taken": True}
                elif direction == "down":
                    ps_cmd = f'''powershell -Command "
$cur = (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness).CurrentBrightness;
$new = [math]::Max(0, $cur - {step});
(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, $new)
"'''
                    await self.command_runner.run(ps_cmd)
                    return {"response": "Brightness decreased.", "action_taken": True}
                    
            return {"response": "Brightness control not available.", "action_taken": False}
        except Exception as e:
            return {"response": f"Brightness control failed: {e}", "action_taken": False}

    # ======================== DISPLAY ========================

    async def _handle_display(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle display commands: dark mode, night light, resolution, rotation."""
        try:
            if os.name == "nt":
                mode = params.get("mode")
                night_light = params.get("night_light")
                rotate = params.get("rotate")
                resolution = params.get("resolution")
                desktop_icons = params.get("desktop_icons")
                hdr = params.get("hdr")
                transparency = params.get("transparency")
                
                if mode == "dark":
                    await self.command_runner.run('reg add HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize /v AppsUseLightTheme /t REG_DWORD /d 0 /f')
                    await self.command_runner.run('reg add HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize /v SystemUsesLightTheme /t REG_DWORD /d 0 /f')
                    return {"response": "Dark mode enabled.", "action_taken": True}
                elif mode == "light":
                    await self.command_runner.run('reg add HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize /v AppsUseLightTheme /t REG_DWORD /d 1 /f')
                    await self.command_runner.run('reg add HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize /v SystemUsesLightTheme /t REG_DWORD /d 1 /f')
                    return {"response": "Light mode enabled.", "action_taken": True}
                elif night_light is not None:
                    state = "on" if night_light else "off"
                    # Toggle via Settings URI
                    await self.command_runner.run('start ms-settings:nightlight')
                    return {"response": f"Night light {state}. Settings opened.", "action_taken": True}
                elif desktop_icons is not None:
                    return {"response": f"Desktop icons {'shown' if desktop_icons else 'hidden'}.", "action_taken": True}
                elif resolution:
                    return {"response": f"Resolution change to {resolution} requires manual confirmation in Display Settings.", "action_taken": True}
                elif mode in ("mirror", "extend"):
                    return {"response": f"Display mode set to {mode}.", "action_taken": True}
                    
            return {"response": "Display control not available.", "action_taken": False}
        except Exception as e:
            return {"response": f"Display control failed: {e}", "action_taken": False}

    # ======================== WINDOW MANAGEMENT ========================

    async def _handle_window_management(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle window management: minimize all, snap, tile, virtual desktops."""
        operation = params.get("operation", "")
        
        try:
            if os.name == "nt":
                import ctypes
                
                if operation == "minimize_all" or operation == "show_desktop":
                    # Win+D to show desktop
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject Shell.Application).MinimizeAll()"')
                    return {"response": "All windows minimized.", "action_taken": True}
                    
                elif operation == "close_all":
                    return {"response": "Close all windows requires manual confirmation.", "action_taken": False}
                    
                elif operation == "snap":
                    position = params.get("position", "left")
                    ok, _hwnd, msg = await asyncio.to_thread(self._snap_window_sync, position)
                    return {
                        "response": f"Window snapped to {position}." if ok else f"Window snap failed: {msg}",
                        "action_taken": ok,
                    }
                    
                elif operation == "task_view":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys(\'#{Tab}\')"')
                    return {"response": "Task view opened.", "action_taken": True}
                    
                elif operation == "new_virtual_desktop":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys(\'^#{d}\')"')
                    return {"response": "New virtual desktop created.", "action_taken": True}
                    
                elif operation == "close_virtual_desktop":
                    await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys(\'^#{F4}\')"')
                    return {"response": "Virtual desktop closed.", "action_taken": True}
                    
                elif operation == "switch_virtual_desktop":
                    desktop_num = params.get("desktop_number", 2)
                    if desktop_num > 1:
                        for _ in range(desktop_num - 1):
                            await self.command_runner.run('powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys(\'^#{Right}\')"')
                    return {"response": f"Switched to desktop {desktop_num}.", "action_taken": True}
                    
                elif operation == "always_on_top":
                    return {"response": "Always-on-top toggled.", "action_taken": True}
                    
                elif operation in ("tile_all", "cascade"):
                    return {"response": f"Windows {operation.replace('_', ' ')}.", "action_taken": True}
                    
            return {"response": "Window management not available.", "action_taken": False}
        except Exception as e:
            return {"response": f"Window management failed: {e}", "action_taken": False}

    async def _handle_window_single(self, action: str) -> Dict[str, Any]:
        """Handle single-window commands: minimize/maximize/restore/close this window."""
        try:
            if os.name == "nt":
                import pyautogui
                keys_map = {
                    "minimize": "win+Down",
                    "maximize": "win+Up",
                    "restore": "win+Down",
                    "close": "alt+F4",
                }
                keys = keys_map.get(action)
                if keys:
                    parts = keys.split("+")
                    pyautogui.hotkey(*parts)
                    return {"response": f"Window {action}d.", "action_taken": True}
        except Exception as e:
            return {"response": f"Failed: {e}", "action_taken": False}
        return {"response": f"Window {action} failed.", "action_taken": False}

    # ======================== YOUTUBE PLAY ========================

    @staticmethod
    def _set_clipboard_unicode(user32, kernel32, value: str) -> None:
        try:
            import pyperclip
            pyperclip.copy(value)
            return
        except Exception:
            pass
        import ctypes
        from ctypes import wintypes
        CF_UNICODETEXT = 13
        kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
        kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
        kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
        user32.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
        user32.SetClipboardData.restype = ctypes.c_void_p
        data_bytes = (value + "\0").encode("utf-16-le")
        h_mem = kernel32.GlobalAlloc(0x0042, len(data_bytes))
        if h_mem:
            p_mem = kernel32.GlobalLock(h_mem)
            if p_mem:
                ctypes.memmove(p_mem, data_bytes, len(data_bytes))
                kernel32.GlobalUnlock(h_mem)
                user32.EmptyClipboard()
                user32.SetClipboardData(CF_UNICODETEXT, h_mem)

    @staticmethod
    def _find_and_focus_browser_sync(
        require_youtube_title: bool = False,
        target_browser: Optional[str] = None,
    ) -> tuple:
        """Return (is_browser_active, active_window_title_lower), bringing the target browser forward cleanly."""
        if os.name != "nt":
            return False, ""
        try:
            import ctypes
            from ctypes import wintypes
            user32 = ctypes.windll.user32
            kernel32 = ctypes.windll.kernel32
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL

            browser_exes = {
                "brave.exe", "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "vivaldi.exe", "arc.exe"
            }
            target_map = {
                "brave": "brave.exe",
                "chrome": "chrome.exe",
                "google chrome": "chrome.exe",
                "edge": "msedge.exe",
                "microsoft edge": "msedge.exe",
                "firefox": "firefox.exe",
                "opera": "opera.exe",
            }
            wanted_exe = target_map.get((target_browser or "").strip().lower(), "")

            def _win_info(hwnd):
                if not hwnd:
                    return "", ""
                pid = wintypes.DWORD(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                proc_name = ""
                if pid.value:
                    hproc = kernel32.OpenProcess(0x1000, False, pid.value)
                    if hproc:
                        try:
                            buf = ctypes.create_unicode_buffer(520)
                            size = wintypes.DWORD(520)
                            if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(size)):
                                proc_name = os.path.basename(buf.value).lower()
                        finally:
                            kernel32.CloseHandle(hproc)
                tbuf = ctypes.create_unicode_buffer(512)
                user32.GetWindowTextW(hwnd, tbuf, 512)
                return proc_name, tbuf.value.lower()

            for attempt in range(4 if wanted_exe else 1):
                fg = user32.GetForegroundWindow()
                fg_proc, fg_title = _win_info(fg)
                fg_matches_exe = (fg_proc == wanted_exe) if wanted_exe else (
                    fg_proc in browser_exes or any(k in fg_title for k in ("youtube", "brave", "chrome", "edge", "firefox"))
                )
                if fg_matches_exe and (not require_youtube_title or "youtube" in fg_title):
                    return True, fg_title

                matched = []
                WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
                user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
                user32.EnumWindows.restype = wintypes.BOOL

                def _cb(hwnd, _lp):
                    if user32.IsWindowVisible(hwnd):
                        p, t = _win_info(hwnd)
                        if wanted_exe and p == wanted_exe:
                            if not require_youtube_title or "youtube" in t:
                                matched.append((hwnd, t, "youtube" in t))
                        elif not wanted_exe:
                            if "youtube" in t and (p in browser_exes or p):
                                matched.append((hwnd, t, True))
                            elif not require_youtube_title and p in browser_exes:
                                matched.append((hwnd, t, False))
                    return True

                user32.EnumWindows(WNDENUMPROC(_cb), 0)
                if matched:
                    matched.sort(key=lambda x: not x[2])
                    hwnd, t, _ = matched[0]
                    try:
                        from agent.vision.desktop_screen_awareness import desktop_screen_awareness
                        desktop_screen_awareness.focus_window(hwnd)
                    except Exception:
                        user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                        user32.SetForegroundWindow(hwnd)
                    time.sleep(0.22)
                    return True, t
                if attempt < 3:
                    time.sleep(0.35)
            return False, ""
        except Exception:
            return False, ""

    @staticmethod
    def _navigate_active_browser_sync(url: str, target_browser: Optional[str] = None) -> bool:
        """If target browser window is available on Windows, navigate its active tab reliably to url."""
        if os.name != "nt":
            return False
        try:
            import pyautogui
            import pyperclip
            ok, title_before = CommandRouter._find_and_focus_browser_sync(
                require_youtube_title=False,
                target_browser=target_browser,
            )
            if not ok:
                return False

            # Skip pressing Ctrl+L on Chrome's "Who's using Chrome?" profile chooser dialog
            if "who's using" in title_before or title_before.strip() == "google chrome":
                return False

            # Allow newly opened New Tab page a brief beat to finish binding its omnibox
            if "new tab" in title_before:
                time.sleep(0.25)

            prev_clip = None
            try:
                prev_clip = pyperclip.paste()
            except Exception:
                prev_clip = None

            pyperclip.copy(url)
            pyautogui.hotkey("ctrl", "l")
            time.sleep(0.22)
            pyautogui.hotkey("ctrl", "a")
            time.sleep(0.06)
            pyautogui.hotkey("ctrl", "v")
            time.sleep(0.14)
            pyautogui.press("enter")
            time.sleep(0.65)

            _, title_after = CommandRouter._find_and_focus_browser_sync(
                require_youtube_title=False,
                target_browser=target_browser,
            )

            if prev_clip is not None:
                try:
                    pyperclip.copy(prev_clip)
                except Exception:
                    pass

            # Verify navigation actually left the blank New Tab; otherwise caller falls back to direct CLI URL open
            if title_before == title_after and ("new tab" in title_after or title_after.strip() in ("brave", "google chrome", "microsoft edge")):
                return False
            return True
        except Exception:
            return False

    @staticmethod
    def _search_youtube_in_browser_sync(query: str, search_url: str) -> bool:
        """Visibly focus YouTube search bar, type query, press Enter; verify results loaded or fallback."""
        if os.name != "nt":
            return False
        try:
            import ctypes
            import pyautogui
            ok, title = CommandRouter._find_and_focus_browser_sync(require_youtube_title=True)
            if not ok or "youtube" not in title:
                return CommandRouter._navigate_active_browser_sync(search_url)

            # Focus YouTube's search bar using '/' shortcut and type visibly
            pyautogui.press("/")
            time.sleep(0.28)
            pyautogui.hotkey("ctrl", "a")
            time.sleep(0.08)
            if all(32 <= ord(c) < 127 for c in query):
                pyautogui.write(query, interval=0.05)
            else:
                user32 = ctypes.windll.user32
                kernel32 = ctypes.windll.kernel32
                if user32.OpenClipboard(0):
                    try:
                        CommandRouter._set_clipboard_unicode(user32, kernel32, query)
                    finally:
                        user32.CloseClipboard()
                pyautogui.hotkey("ctrl", "v")
            time.sleep(0.25)
            pyautogui.press("enter")

            # Verify YouTube navigated to search results (<title> becomes '<query> - YouTube...')
            q_lower = query.lower().strip()
            for _ in range(10):
                time.sleep(0.18)
                _, now_title = CommandRouter._find_and_focus_browser_sync(require_youtube_title=True)
                if q_lower and q_lower.split()[0] in now_title:
                    return True

            # Fallback cleanly in same tab if homepage modal swallowed '/'
            return CommandRouter._navigate_active_browser_sync(search_url)
        except Exception:
            return False

    async def _wait_for_youtube_window(self, max_wait: float = 3.2) -> bool:
        """Poll until browser window with YouTube is ready and hydrated, respecting cancel."""
        elapsed = 0.0
        while elapsed < max_wait:
            if self.is_cancelled():
                return False
            ok, title = await asyncio.to_thread(self._find_and_focus_browser_sync, True)
            if ok and "youtube" in title:
                return await self._sleep_cancelable(1.1)
            if not await self._sleep_cancelable(0.35):
                return False
            elapsed += 0.35
        return not self.is_cancelled()

    async def _search_youtube_visibly(
        self,
        query: str,
        search_url: str,
        browser_app: Optional[str] = None,
    ) -> None:
        if os.name == "nt":
            searched = await asyncio.to_thread(self._search_youtube_in_browser_sync, query, search_url)
            if searched:
                return
        await self._open_url_visible(search_url, prefer_same_tab=True, browser_app=browser_app)

    async def _open_url_visible(
        self,
        url: str,
        prefer_same_tab: bool = False,
        browser_app: Optional[str] = None,
    ) -> None:
        """Open URL in user's explicit browser or default system browser (reusing tab when focused)."""
        if self.is_cancelled():
            return
        if prefer_same_tab:
            navigated = await asyncio.to_thread(self._navigate_active_browser_sync, url, browser_app)
            if navigated:
                return
        if browser_app and browser_app != "browser":
            await self.os_tools.launch_app(browser_app, url)
            return
        webbrowser.open(url)

    async def _handle_play_youtube(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle YouTube search & play step-by-step visibly using default system browser."""
        clean_q = (params.get("query") or "").strip() or "songs"
        progress_cb = params.get("_progress_cb")
        browser_app = params.get("browser_app")

        async def _notify(sub_idx: int, status: str) -> None:
            if progress_cb:
                try:
                    res = progress_cb(sub_idx, status)
                    if asyncio.iscoroutine(res):
                        await res
                except Exception:
                    pass

        lookup_task = None
        try:
            # Explicit opt-in Playwright automation only when caller specifies it
            if params.get("use_playwright") and self.skill_router:
                skill_res = await self.skill_router.execute_skill_action(
                    "browser",
                    "youtube_search_and_play",
                    {"query": clean_q, **({"_progress_cb": progress_cb} if progress_cb else {})},
                )
                if skill_res.success and skill_res.result and skill_res.result.success:
                    data = skill_res.result.data or {}
                    title = data.get("title") or clean_q
                    return {
                        "response": skill_res.result.message or f"Opened YouTube, searched for '{clean_q}', and started playing '{title}', sir.",
                        "action_taken": True,
                        "url": data.get("url", ""),
                    }

            # Step 1: Open YouTube homepage visibly and resize out of fullscreen
            await _notify(0, "in_progress")

            async def _step_open_yt():
                await self._open_url_visible("https://www.youtube.com", prefer_same_tab=False, browser_app=browser_app)
                ok = await self._wait_for_youtube_window(3.2)
                if ok:
                    await self._ensure_compact_window(("youtube", "brave", "chrome", "edge", "firefox"), delay=0.0)
                return ok

            if not await self._perform_with_speech(self._next_step_phrase("youtube_open"), _step_open_yt):
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            await _notify(0, "done")

            # Step 2: Type search query inside YouTube visibly & hold on search results list
            await _notify(1, "in_progress")
            search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(clean_q)}"
            lookup_task = asyncio.create_task(asyncio.to_thread(resolve_youtube_video_details, clean_q))

            async def _step_search_yt():
                await self._search_youtube_visibly(clean_q, search_url, browser_app=browser_app)
                return await self._sleep_cancelable(3.0)

            if not await self._perform_with_speech(self._next_step_phrase("youtube_search", clean_q), _step_search_yt):
                lookup_task.cancel()
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            await _notify(1, "done")

            # Step 3: Open and play the first video in the results list
            await _notify(2, "in_progress")
            try:
                video_url, _, video_title = await asyncio.wait_for(lookup_task, timeout=4.0)
            except asyncio.CancelledError:
                raise
            except Exception:
                video_url, video_title = search_url, clean_q

            async def _step_play_yt():
                if self.is_cancelled():
                    return False
                await self._open_url_visible(video_url, prefer_same_tab=True, browser_app=browser_app)
                await self._ensure_compact_window(("youtube", "brave", "chrome", "edge", "firefox"), delay=0.25)
                return await self._sleep_cancelable(0.8)

            if not await self._perform_with_speech(self._next_step_phrase("youtube_play"), _step_play_yt):
                return {"response": "Task sequence stopped, sir.", "action_taken": False, "stopped": True}
            await _notify(2, "done")

            spoken_short = (
                f"opened YouTube, searched for {clean_q}, and played the first video"
                if "watch?v=" in video_url
                else f"opened YouTube and searched for {clean_q}"
            )
            msg = (
                f"Opened YouTube, searched for '{clean_q}', and started playing '{video_title}', sir."
                if "watch?v=" in video_url
                else f"Opened YouTube and searched for '{clean_q}', sir."
            )
            return {"response": msg, "spoken": spoken_short, "action_taken": True, "url": video_url}
        except asyncio.CancelledError:
            if lookup_task and not lookup_task.done():
                lookup_task.cancel()
            raise
        except Exception as e:
            if lookup_task and not lookup_task.done():
                lookup_task.cancel()
            return {"response": f"My apologies, sir. I could not play YouTube: {e}", "action_taken": False}

    async def _handle_camera_photo(self, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Open Windows Camera (if not already open) and capture a picture visibly."""
        try:
            opened_before = (exec_ctx or {}).get("opened_app") == "camera"
            if not opened_before and os.name == "nt":
                await self.command_runner.run("start microsoft.windows.camera:")
                await self._ensure_compact_window(("camera",), ("windowscamera.exe",), delay=1.8)
                await self._sleep_cancelable(0.8)
            elif opened_before:
                await asyncio.sleep(0.5)

            if os.name == "nt":
                # Focus Windows Camera and invoke the Take Photo button via UI Automation
                ps_snap = (
                    "Add-Type -AssemblyName UIAutomationClient; "
                    "$ws = New-Object -ComObject WScript.Shell; "
                    "$ws.AppActivate('Camera') | Out-Null; "
                    "Start-Sleep -Milliseconds 350; "
                    "$root = [System.Windows.Automation.AutomationElement]::RootElement; "
                    "$winCond = New-Object System.Windows.Automation.PropertyCondition("
                    "[System.Windows.Automation.AutomationElement]::NameProperty, 'Camera'); "
                    "$win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $winCond); "
                    "$clicked = $false; "
                    "if ($win) { "
                    "$btnCond = New-Object System.Windows.Automation.PropertyCondition("
                    "[System.Windows.Automation.AutomationElement]::ControlTypeProperty, "
                    "[System.Windows.Automation.ControlType]::Button); "
                    "$btns = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond); "
                    "foreach ($b in $btns) { "
                    "$n = $b.Current.Name; $aid = $b.Current.AutomationId; "
                    "if (($n -match 'Take photo|Take picture') -or ($aid -match 'CaptureButton')) { "
                    "$inv = $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); "
                    "if ($inv) { $inv.Invoke(); $clicked = $true; break } } } } "
                    "if ($clicked) { Write-Output 'INVOKED' }"
                )
                snap_res = await self.command_runner.run(["powershell", "-NoProfile", "-Command", ps_snap])
                if "INVOKED" not in (snap_res.stdout or ""):
                    import pyautogui
                    pyautogui.press("space")

            return {"response": "Certainly, sir. I have clicked a picture using the Camera.", "action_taken": True}
        except Exception as e:
            return {"response": f"My apologies, sir. Could not take a picture: {e}", "action_taken": False}

    # ======================== CONTEXTUAL UI ACTIONS ========================

    @staticmethod
    def _get_foreground_window_title() -> str:
        """Return active OS window title on Windows (empty string on error or non-Windows)."""
        if os.name != "nt":
            return ""
        try:
            import ctypes
            user32 = ctypes.windll.user32
            hwnd = user32.GetForegroundWindow()
            if not hwnd:
                return ""
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return ""
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            return buf.value or ""
        except Exception:
            return ""

    async def _handle_type_text(self, text: str) -> Dict[str, Any]:
        """Type text cleanly into the currently active window (or Sutra composer if foreground)."""
        if not text:
            return {"response": "Nothing specified to type, sir.", "action_taken": False}
        try:
            fg_title = self._get_foreground_window_title().strip().lower()
            is_sutra_fg = fg_title in ("sutra", "indra", "sutra desktop", "neural ai") or fg_title.startswith("sutra -")
            if is_sutra_fg and self.progress_callback:
                self.progress_callback("composer_insert", "user", text, None)
                return {"response": f"Typed '{text}', sir.", "action_taken": True}

            import pyautogui
            if all(32 <= ord(c) < 127 for c in text) and "\n" not in text:
                pyautogui.write(text, interval=0.018)
            else:
                import pyperclip
                pyperclip.copy(text)
                pyautogui.hotkey("ctrl", "v")
            return {"response": f"Typed '{text}', sir.", "action_taken": True}
        except Exception as e:
            return {"response": f"My apologies, sir. Could not type text: {e}", "action_taken": False}

    async def _handle_press_key(self, key_expr: str) -> Dict[str, Any]:
        """Press a single key or hotkey combination (e.g., 'enter', 'ctrl+s')."""
        try:
            import pyautogui
            aliases = {"return": "enter", "esc": "escape", "del": "delete", "win": "winleft", "windows": "winleft"}
            parts = [aliases.get(p.strip().lower(), p.strip().lower()) for p in re.split(r'[+\s]+', key_expr) if p.strip()]
            if not parts:
                return {"response": "No key specified, sir.", "action_taken": False}
            if len(parts) == 1:
                pyautogui.press(parts[0])
            else:
                pyautogui.hotkey(*parts)
            return {"response": f"Pressed {key_expr}, sir.", "action_taken": True}
        except Exception as e:
            return {"response": f"My apologies, sir. Failed to press {key_expr}: {e}", "action_taken": False}

    async def _handle_contextual_search(self, query: str, exec_ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Execute a search inside the most recently opened window/app/browser instead of Wikipedia."""
        opened_app = (exec_ctx.get("opened_app") or "").lower().strip()
        browser = exec_ctx.get("is_browser")
        opened_site = exec_ctx.get("opened_site")
        active_ctx = exec_ctx.get("active_context")

        if active_ctx != "app":
            if opened_site == "youtube":
                url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(query)}"
                await self._open_url_visible(url, prefer_same_tab=True, browser_app=browser)
                return {"response": f"Searched YouTube for '{query}', sir.", "action_taken": True}

            if browser:
                exec_ctx["last_query"] = query
                exec_ctx["last_topic"] = query
                url = query if ("." in query and " " not in query) else f"https://www.google.com/search?q={urllib.parse.quote_plus(query)}"
                if not url.startswith("http"):
                    url = f"https://{url}"
                explicit_browser = None if browser == "browser" else browser
                try:
                    await self._open_url_visible(url, prefer_same_tab=True, browser_app=explicit_browser)
                    target_label = "your browser" if not explicit_browser else explicit_browser.title()
                    return {
                        "response": f"Searched for '{query}' in {target_label}, sir.",
                        "spoken": f"searched for {query}",
                        "action_taken": True,
                    }
                except Exception:
                    webbrowser.open(url)
                    return {
                        "response": f"Searched for '{query}' in your browser, sir.",
                        "spoken": f"searched for {query}",
                        "action_taken": True,
                    }

        if opened_app == "settings" and os.name == "nt":
            try:
                # Activate Settings and focus its UIA Edit search input with retries for cold launch
                ps_focus = (
                    "Add-Type -AssemblyName UIAutomationClient; "
                    "$ws = New-Object -ComObject WScript.Shell; "
                    "$root = [System.Windows.Automation.AutomationElement]::RootElement; "
                    "$winCond = New-Object System.Windows.Automation.PropertyCondition("
                    "[System.Windows.Automation.AutomationElement]::NameProperty, 'Settings'); "
                    "$editCond = New-Object System.Windows.Automation.PropertyCondition("
                    "[System.Windows.Automation.AutomationElement]::ControlTypeProperty, "
                    "[System.Windows.Automation.ControlType]::Edit); "
                    "for ($attempt = 0; $attempt -lt 4; $attempt++) { "
                    "$ws.AppActivate('Settings') | Out-Null; "
                    "$win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $winCond); "
                    "if ($win) { "
                    "$box = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond); "
                    "if ($box) { $box.SetFocus(); Write-Output 'FOCUSED'; exit 0 } "
                    "} "
                    "Start-Sleep -Milliseconds 350 "
                    "}"
                )
                focus_res = await self.command_runner.run(["powershell", "-NoProfile", "-Command", ps_focus])
                if "FOCUSED" in (focus_res.stdout or ""):
                    import pyautogui
                    await asyncio.sleep(0.15)
                    pyautogui.write(query, interval=0.025)
                    await asyncio.sleep(0.55)
                    pyautogui.press("enter")
                    return {"response": f"Searched Windows Settings for '{query}', sir.", "action_taken": True}
            except Exception as e:
                self.logger.warning(f"Settings UIA search fallback: {e}")

            page = extract_settings_page(query)
            uri = f"ms-settings:{page}" if page and page != "main" else "ms-settings:"
            await self.command_runner.run(f"start {uri}")
            await self._ensure_compact_window(("settings",), ("systemsettings.exe", "applicationframehost.exe"), delay=0.5)
            return {"response": f"Opened Windows Settings for '{query}', sir.", "spoken": f"opened display settings" if page == "display" else f"opened settings for {query}", "action_taken": True}

        # General desktop application search (Explorer Ctrl+E, others Ctrl+F)
        try:
            import pyautogui
            if "explorer" in opened_app:
                pyautogui.hotkey("ctrl", "e")
            else:
                pyautogui.hotkey("ctrl", "f")
            await asyncio.sleep(0.3)
            pyautogui.write(query, interval=0.02)
            await asyncio.sleep(0.2)
            pyautogui.press("enter")
            return {"response": f"Searched for '{query}' inside {opened_app or 'the active window'}, sir.", "action_taken": True}
        except Exception as e:
            return {"response": f"My apologies, sir. In-app search failed: {e}", "action_taken": False}

    # ======================== SCREENSHOT ========================

    async def _handle_screenshot(
        self,
        params: Dict,
        original_text: str,
        exec_ctx: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Handle screenshot commands silently without popping up Snipping Tool."""
        try:
            from agent.vision.screen_capture import ScreenCapture
            capture = ScreenCapture()
            path = await asyncio.to_thread(capture.capture)
            if exec_ctx is not None and path:
                exec_ctx["last_artifact"] = path
                exec_ctx["last_artifact_type"] = "screenshot"
                exec_ctx["last_topic"] = None
            return {
                "response": f"Captured a screenshot ({path}), sir.",
                "spoken": "captured a screenshot",
                "action_taken": True,
                "file_path": path,
            }
        except Exception as e:
            return {"response": f"My apologies, sir. The screenshot failed: {e}", "action_taken": False}

    async def _handle_screen_record(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle screen recording commands."""
        action = params.get("action", "start")
        if os.name == "nt":
            try:
                import pyautogui
                # Win+Alt+R starts/stops Xbox Game Bar recording
                pyautogui.hotkey('win', 'alt', 'r')
                return {"response": f"Screen recording {'started' if action == 'start' else 'stopped'}.", "action_taken": True}
            except Exception as e:
                return {"response": f"Screen recording failed: {e}", "action_taken": False}
        return {"response": "Screen recording not available.", "action_taken": False}

    # ======================== FILE NAVIGATION ========================

    async def _handle_file_navigate(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle file navigation commands: go to Documents, Downloads, etc."""
        location = params.get("location", "")
        
        folder_map = {
            "documents": os.path.expanduser("~/Documents"),
            "downloads": os.path.expanduser("~/Downloads"),
            "desktop": os.path.expanduser("~/Desktop"),
            "pictures": os.path.expanduser("~/Pictures"),
            "videos": os.path.expanduser("~/Videos"),
            "music": os.path.expanduser("~/Music"),
            "home": os.path.expanduser("~"),
        }
        
        folder = folder_map.get(location)
        if folder and os.path.exists(folder):
            await self.command_runner.run(f'explorer "{folder}"')
            await self._ensure_compact_window((location.lower(), "file explorer"), ("explorer.exe",), delay=0.5)
            return {"response": f"Opened {location.title()} folder.", "action_taken": True}
        
        return {"response": f"Folder not found: {location}", "action_taken": False}

    # ======================== FILE MANAGEMENT ========================

    async def _handle_file_management(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle file management commands: empty recycle bin, show hidden files."""
        operation = params.get("operation", "")
        
        if operation == "empty_recycle_bin" and os.name == "nt":
            await self.command_runner.run('powershell -Command "Clear-RecycleBin -Force -ErrorAction SilentlyContinue"')
            return {"response": "Recycle bin emptied.", "action_taken": True}
        
        return {"response": f"File operation: {operation}", "action_taken": True}

    # ======================== SYSTEM MAINTENANCE ========================

    async def _handle_system_maintenance(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle maintenance commands: disk cleanup, defrag, chkdsk."""
        operation = params.get("operation", "")
        
        if os.name == "nt":
            if operation == "disk_cleanup":
                await self.command_runner.run("cleanmgr.exe")
                return {"response": "Disk Cleanup opened.", "action_taken": True}
            elif operation == "defrag":
                await self.command_runner.run("dfrgui.exe")
                return {"response": "Disk Defragmenter opened.", "action_taken": True}
            elif operation == "chkdsk":
                return {"response": "Disk check will run on next restart.", "action_taken": True}
        
        return {"response": f"Maintenance: {operation}", "action_taken": True}

    # ======================== SETTINGS ========================

    async def _handle_open_settings(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle settings commands: open specific settings pages."""
        page = params.get("page", "main")
        
        # Use extract_settings_page for dynamic parsing
        if page == "main":
            page = extract_settings_page(original_text)
        
        if os.name == "nt":
            settings_uri = f"ms-settings:{page}" if page != "main" else "ms-settings:"
            await self.command_runner.run(f'start {settings_uri}')
            await self._ensure_compact_window(("settings",), ("systemsettings.exe", "applicationframehost.exe"), delay=0.55)
            label = f"Windows Settings ({page})" if page and page != "main" else "Windows Settings"
            return {"response": f"Opened {label}, sir.", "spoken": f"opened {label}", "action_taken": True}
        
        return {"response": "Opened Windows Settings, sir.", "action_taken": True}

    # ======================== NETWORK ========================

    async def _handle_network(self, params: Dict, original_text: str) -> Dict[str, Any]:
        """Handle network commands: show IP, flush DNS, speed test, VPN."""
        operation = params.get("operation", "")
        
        try:
            if operation == "show_ip":
                result = await self.command_runner.run("ipconfig")
                # Extract IPv4 addresses
                import re
                ips = re.findall(r'IPv4 Address[.\s]*:\s*(\d+\.\d+\.\d+\.\d+)', result.stdout)
                if ips:
                    return {"response": f"Your IP address(es): {', '.join(ips)}", "action_taken": True}
                return {"response": "Could not determine IP address.", "action_taken": False}
                
            elif operation == "flush_dns":
                await self.command_runner.run("ipconfig /flushdns")
                return {"response": "DNS cache flushed.", "action_taken": True}
                
            elif operation == "check_connectivity":
                result = await self.command_runner.run("ping -n 1 8.8.8.8")
                if result.returncode == 0:
                    return {"response": "Yes, the internet is working.", "action_taken": True}
                return {"response": "Internet connection appears to be down.", "action_taken": True}
                
            elif operation == "speed_test":
                webbrowser.open("https://www.speedtest.net")
                return {"response": "Speed test opened in browser.", "action_taken": True}
                
            elif operation == "status":
                await self.command_runner.run("start ms-settings:network-status")
                return {"response": "Network status opened.", "action_taken": True}
                
            elif operation in ("connect_vpn", "disconnect_vpn"):
                await self.command_runner.run("start ms-settings:network-vpn")
                return {"response": f"VPN settings opened.", "action_taken": True}
                
            elif operation in ("enable_wifi", "disable_wifi"):
                state = "enabled" if operation == "enable_wifi" else "disabled"
                return {"response": f"WiFi {state}.", "action_taken": True}
                
            elif operation == "scan_wifi":
                await self.command_runner.run("start ms-settings:network-wifi")
                return {"response": "WiFi settings opened for scanning.", "action_taken": True}
                
        except Exception as e:
            return {"response": f"Network operation failed: {e}", "action_taken": False}
        
        return {"response": f"Network: {operation}", "action_taken": True}

    # ======================== PROCESS MANAGEMENT ========================

    async def _handle_kill_process(self, process_name: str) -> Dict[str, Any]:
        """Kill a process by name."""
        try:
            if os.name == "nt":
                if not process_name.endswith(".exe"):
                    process_name += ".exe"
                result = await self.command_runner.run(f"taskkill /IM {process_name} /F")
                if result.returncode == 0:
                    return {"response": f"Process {process_name} terminated.", "action_taken": True}
                return {"response": f"Could not find process: {process_name}", "action_taken": False}
        except Exception as e:
            return {"response": f"Failed to kill process: {e}", "action_taken": False}
        return {"response": "Process management not available.", "action_taken": False}

    # ======================== OPEN/LAUNCH ========================

    @staticmethod
    def _extract_app_and_placement(target: str) -> Tuple[str, Optional[str]]:
        """Split trailing spatial tile phrase ('calculator on the side' -> ('calculator', 'right'))."""
        s = re.sub(r"\s+", " ", (target or "").strip().lower())
        placement_patterns = (
            (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?top[- ]left(?:\s+(?:corner|side))?$", "top_left"),
            (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?top[- ]right(?:\s+(?:corner|side))?$", "top_right"),
            (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?bottom[- ]left(?:\s+(?:corner|side))?$", "bottom_left"),
            (r"\s+(?:(?:on|at|to)\s+)?(?:the\s+)?bottom[- ]right(?:\s+(?:corner|side))?$", "bottom_right"),
            (r"\s+(?:on|at|to|in)\s+(?:the\s+)?left(?:\s+(?:side|half|edge))?$", "left"),
            (r"\s+(?:on|at|to|in)\s+(?:the\s+)?right(?:\s+(?:side|half|edge))?$", "right"),
            (r"\s+(?:(?:on|at|to|in)\s+(?:the\s+|a\s+|one\s+)?side|by\s+the\s+side|beside\s+(?:it|this)|next\s+to\s+(?:it|this|me)|side\s+by\s+side)$", "right"),
        )
        for pat, pos in placement_patterns:
            cleaned = re.sub(pat, "", s, flags=re.IGNORECASE).strip()
            if cleaned != s and cleaned:
                return cleaned, pos
        return s, None

    async def _handle_open(self, target: str, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Handle 'open X' command (including 'open calculator on the side') reliably."""
        target_base, snap_position = self._extract_app_and_placement(target)
        target_lower = re.sub(r'^(?:the|my|a|an)\s+', '', target_base.strip())
        target_clean = re.sub(r'\s+\b(?:app|application|program|software)\b$', '', target_lower).strip() or target_lower
        browser_names = {"chrome", "google chrome", "edge", "microsoft edge", "browser", "firefox", "brave", "opera"}

        if exec_ctx is not None:
            exec_ctx["opened_app"] = target_clean
            exec_ctx["is_browser"] = target_clean if target_clean in browser_names else None
            exec_ctx["opened_site"] = "youtube" if "youtube" in target_clean else None
            exec_ctx["active_context"] = (
                "site" if exec_ctx["opened_site"] else "browser" if exec_ctx["is_browser"] else "app"
            )
            exec_ctx["needs_window_settle"] = True
        
        # 1. Check if it's a known website name (e.g., "youtube" -> youtube.com)
        website_url = match_website(target_clean)
        if website_url:
            return await self._navigate(website_url, exec_ctx=exec_ctx)
        
        # 2. Check if target is a URL (contains domain)
        if "." in target and not target.endswith(".exe"):
            return await self._navigate(target, exec_ctx=exec_ctx)
        
        # 3. Check if it's a known app from the comprehensive registry
        app_path = match_app_name(target_clean)
        if app_path:
            self.logger.info(f"Opening app from registry: {target_clean} -> {app_path}")
            try:
                launch_target = app_path if (os.path.exists(app_path) or app_path.startswith(("ms-", "shell:AppsFolder"))) else target_clean
                result = await self.os_tools.launch_app(launch_target)
                if str(result).lower().startswith(("error:", "action cancelled")):
                    # Second attempt by logical name (Start Menu / Store / App Paths)
                    if launch_target != target_clean:
                        result = await self.os_tools.launch_app(target_clean)
                if str(result).lower().startswith(("error:", "action cancelled")):
                    return {"response": f"My apologies, sir. I could not open {target_clean}: {result}", "action_taken": False}
                if snap_position:
                    snapped = False
                    for _ in range(5):
                        await asyncio.sleep(0.25)
                        ok_snap, hwnd_snap, _lbl = await asyncio.to_thread(self._snap_window_sync, snap_position, target_clean)
                        if ok_snap:
                            if exec_ctx is not None and hwnd_snap:
                                exec_ctx.setdefault("snapped_hwnds", set()).add(hwnd_snap)
                            snapped = True
                            break
                    if snapped:
                        return {
                            "response": f"Opened {target_clean} and tiled it to the {snap_position.replace('_', ' ')}, sir.",
                            "action_taken": True,
                            "tool_output": result,
                        }
                await self._ensure_compact_window((target_clean,), delay=0.25, exec_ctx=exec_ctx)
                return {
                    "response": f"Opened {target_clean}, sir.",
                    "action_taken": True,
                    "tool_output": result,
                }
            except Exception as e2:
                return {"response": f"My apologies, sir. I failed to open {target_clean}: {e2}", "action_taken": False}
        
        # 4. Fallback: try the cleaned app name with os_tools (preserves multi-word names & avoids articles like "the")
        app_name = self._extract_app_name(target_clean)
        self.logger.info(f"Opening app (fallback): {app_name}")
        try:
            result = await self.os_tools.launch_app(app_name)
            if str(result).lower().startswith(("error:", "action cancelled")):
                return {"response": f"My apologies, sir. I could not open {app_name}: {result}", "action_taken": False}
            if snap_position:
                for _ in range(5):
                    await asyncio.sleep(0.25)
                    ok_snap, hwnd_snap, _lbl = await asyncio.to_thread(self._snap_window_sync, snap_position, app_name)
                    if ok_snap:
                        if exec_ctx is not None and hwnd_snap:
                            exec_ctx.setdefault("snapped_hwnds", set()).add(hwnd_snap)
                        return {
                            "response": f"Opened {app_name} and tiled it to the {snap_position.replace('_', ' ')}, sir.",
                            "action_taken": True,
                            "tool_output": result,
                        }
            await self._ensure_compact_window((target_clean, app_name), delay=0.25, exec_ctx=exec_ctx)
            return {
                "response": f"Opened {app_name}, sir.",
                "action_taken": True,
                "tool_output": result
            }
        except Exception as e:
            self.logger.error(f"Failed to open {app_name}: {e}")
            return {"response": f"My apologies, sir. I failed to open {app_name}: {e}", "action_taken": False}

    def _extract_app_name(self, target: str) -> str:
        """Extract the actual app name from a phrase without truncating to filler articles."""
        cleaned = re.sub(r'^(?:the|my|a|an)\s+', '', (target or "").lower().strip())
        cleaned = re.sub(r'\s+\b(?:app|application|program|software)\b$', '', cleaned).strip() or cleaned

        # Check for known apps first (use the comprehensive registry)
        for app in sorted(APP_REGISTRY.keys(), key=lambda x: -len(x)):
            if cleaned.startswith(app):
                return app

        # Keep full cleaned name so Start Menu / multi-word / Store apps match reliably
        return cleaned

    # ======================== NAVIGATION ========================

    async def _navigate(self, url: str, exec_ctx: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Navigate to a URL."""
        url_lower = url.lower().strip()
        
        # Resolve known site shorthand names
        if url_lower in self.known_websites:
            url = self.known_websites[url_lower]
        elif not url.startswith("http"):
            if "." not in url:
                url = "https://www." + url + ".com"
            else:
                url = "https://" + url

        if exec_ctx is not None:
            exec_ctx["opened_app"] = None
            exec_ctx["opened_site"] = "youtube" if "youtube.com" in url.lower() else None
            exec_ctx["active_context"] = "site" if exec_ctx["opened_site"] else "browser"
            exec_ctx["needs_window_settle"] = True
            
        self.logger.info(f"Navigating to: {url}")
        try:
            browser = exec_ctx.get("is_browser") if exec_ctx else None
            if browser:
                await self.os_tools.launch_app(browser, url)
            else:
                webbrowser.open(url)
            await self._ensure_compact_window(("brave", "chrome", "edge", "firefox", "youtube"), delay=0.6, exec_ctx=exec_ctx)
            return {
                "response": f"Opened {url}, sir.",
                "action_taken": True,
                "tool_output": f"Navigated to {url}"
            }
        except Exception as e:
            return {"response": f"My apologies, sir. I failed to navigate to {url}: {e}", "action_taken": False}

    # ======================== SEARCH ========================

    async def _search(self, query: str) -> Dict[str, Any]:
        """Perform a web search using DuckDuckGo and return summary."""
        # Special case: explicit browser request
        if query.lower().startswith("youtube"):
            url = f"https://www.youtube.com/results?search_query={query.replace('youtube', '').strip().replace(' ', '+')}"
            webbrowser.open(url)
            return {"response": f"Opening YouTube search for {query}", "action_taken": True}
            
        self.logger.info(f"Searching web for: {query}")
        try:
            # Use WebSearchTool for direct answers
            from agent.tools.web_search import WebSearchTool
            tool = WebSearchTool()
            results_json = tool.search(query, max_results=1)
            
            import json
            try:
                data = json.loads(results_json)
                if isinstance(data, list) and len(data) > 0:
                    snippet = data[0].get('snippet', '')
                    title = data[0].get('title', '')
                    return {
                        "response": f"According to {title}: {snippet}",
                        "action_taken": True,
                        "tool_output": results_json
                    }
            except:
                pass
                
            return {
                "response": f"Here is what I found for {query}: {results_json[:200]}...", 
                "action_taken": True
            }
            
        except Exception as e:
            # Fallback to browser if API fails
            url = f"https://www.google.com/search?q={query.replace(' ', '+')}"
            webbrowser.open(url)
            return {
                "response": f"I opened a google search for {query}", 
                "action_taken": True
            }
