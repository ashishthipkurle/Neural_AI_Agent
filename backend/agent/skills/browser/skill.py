
import logging
import os
import re
import time
import asyncio
from typing import List, Dict, Any, Optional
from agent.skills.base_skill import BaseSkill, SkillManifest, SkillResult, SkillHealth

# Try imports
try:
    from playwright.async_api import async_playwright, Page, BrowserContext
except ImportError:
    async_playwright = None
    Page = None
    BrowserContext = None

class AdvancedBrowserSkill(BaseSkill):
    """
    Module 7: Advanced Browser Agent
    Stealth browsing, session persistence, and CAPTCHA handling.
    
    Key design decisions:
    - Browser engine launches lazily on first browser action (never opens about:blank on server startup)
    - page.bring_to_front() is called before every navigation for visibility
    """

    def __init__(self, config: Dict[str, Any]):
        self._name = "browser"
        super().__init__()
        self.config = config
        self.headless = self.config.get('browser', {}).get('headless', False) # Default to Visible
        self.stealth_mode = self.config.get('browser', {}).get('stealth', True)
        
        self.playwright = None
        self.browser = None
        self.context = None
        self.page = None
        self._browser_pid = None
        self._cancel_requested = False

    def request_cancel(self) -> None:
        self._cancel_requested = True

    def clear_cancel(self) -> None:
        self._cancel_requested = False

    @property
    def name(self) -> str:
        return self._name

    @property
    def manifest(self) -> SkillManifest:
        return SkillManifest(
            name=self.name,
            version="1.0.0",
            description="Advanced web browsing with stealth capabilities.",
            actions=["browse", "navigate", "go_to", "click", "type", "press_key", "extract", "extract_article", "scrape", "google_search", "consult_ai", "browser_chat_loop", "youtube_search_and_play"],
            requires=["playwright"],
            permissions=["network"]
        )

    def can_handle(self, intent: str, context: Optional[Dict] = None) -> float:
        text = intent.lower() if isinstance(intent, str) else str(intent).lower()
        if "browse" in text or "go to" in text or "website" in text:
            return 0.9
        return 0.0

    async def on_start(self):
        """Verify Playwright availability without launching Chrome until first browser action."""
        if not async_playwright:
            self.logger.warning("Playwright not installed.")
            self._health = SkillHealth.UNAVAILABLE
            return

        self._health = SkillHealth.READY
        self.logger.info(
            f"Browser skill ready (headless={self.headless}). Chrome launch deferred until first browser task."
        )
        super().on_load()

    async def _ensure_browser_started(self):
        """Lazily initialize Playwright and Chromium browser context on first use."""
        if self.context:
            return
        if not async_playwright:
            self.logger.warning("Playwright not installed.")
            self._health = SkillHealth.UNAVAILABLE
            return

        try:
            import os
            if os.name == 'nt':
                import asyncio as _asyncio
                loop = _asyncio.get_running_loop()
                self.logger.info(f"Current event loop type: {type(loop).__name__}")

            if not self.playwright:
                self.playwright = await async_playwright().start()

            # Launch browser engine in compact restored window (never fullscreen/maximized)
            args = ["--window-size=1100,720", "--disable-notifications"]
            if self.stealth_mode:
                args.extend(["--disable-blink-features=AutomationControlled"])

            use_persistent = bool(self.config.get("browser", {}).get("persistent_profile", True))
            if use_persistent and not self.headless:
                from agent.core.data_paths import get_runtime_data_root
                profile_dir = os.path.abspath(self.config.get("browser", {}).get("profile_dir") or str(get_runtime_data_root() / "browser_profile"))
                try:
                    os.makedirs(profile_dir, exist_ok=True)
                    self.context = await self.playwright.chromium.launch_persistent_context(
                        user_data_dir=profile_dir,
                        headless=self.headless,
                        args=args,
                        no_viewport=True,
                    )
                    self.browser = None
                    self._browser_pid = None
                    self.logger.info(f"Browser using persistent profile: {profile_dir}")
                except Exception as persist_err:
                    self.logger.warning(f"Persistent browser profile unavailable ({persist_err}); using ephemeral context.")
                    self.context = None

            if self.context is None:
                self.browser = await self.playwright.chromium.launch(
                    headless=self.headless,
                    args=args
                )
                try:
                    self._browser_pid = self.browser.process.pid if getattr(self.browser, "process", None) else None
                except Exception:
                    self._browser_pid = None

                # Create context using native Chromium User-Agent (avoids stale Chrome/120 YouTube shell blocks)
                self.context = await self.browser.new_context(
                    no_viewport=True  # Use full window size (no fixed viewport)
                )

            # Additional stealth scripts
            if self.stealth_mode:
                await self.context.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")

            self._health = SkillHealth.READY
            self.logger.info(f"Browser started (headless={self.headless}).")
            super().on_load()
        except Exception as e:
            import traceback
            self.logger.error(f"Failed to start browser: {type(e).__name__}: {e}")
            self.logger.error(f"Traceback:\n{traceback.format_exc()}")
            self._health = SkillHealth.DEGRADED

    async def _is_page_alive(self) -> bool:
        """Check if the current page/browser connection is still alive."""
        if not self.page:
            return False
        try:
            await self.page.title()  # lightweight probe
            return True
        except Exception:
            return False

    async def _recover_browser(self):
        """Tear down dead browser and re-launch from scratch."""
        self.logger.warning("Browser connection lost. Recovering...")
        # Close stale handles silently
        for obj_name in ("page", "context", "browser", "playwright"):
            obj = getattr(self, obj_name, None)
            if obj:
                try:
                    if hasattr(obj, 'close'):
                        await obj.close()
                    elif hasattr(obj, 'stop'):
                        await obj.stop()
                except Exception:
                    pass
            setattr(self, obj_name, None)
        # Re-init
        self._loaded = False
        await self._ensure_browser_started()
        self.logger.info("Browser recovered successfully." if self.context else "Browser recovery FAILED.")

    async def _recycle_page(self):
        """Close current page and create a fresh one to release DOM memory."""
        if self.page:
            try:
                await self.page.close()
            except Exception:
                pass
            self.page = None
        if self.context:
            self.page = await self.context.new_page()
            self.logger.info("Browser page recycled (fresh page).")

    async def _ensure_page(self):
        """Create page on first use, or recover if the browser crashed."""
        # Check if existing page is alive
        if self.page:
            if await self._is_page_alive():
                return
            # Page exists but is dead — recycle or recover
            self.logger.warning("Page is stale (browser may have crashed).")
            self.page = None

        if self.context:
            try:
                existing_pages = [p for p in (self.context.pages or []) if not p.is_closed()]
                self.page = existing_pages[0] if existing_pages else await self.context.new_page()
                self.logger.info("Browser page ready (first use).")
            except Exception:
                # Context is also dead — full recovery
                await self._recover_browser()
                if self.context:
                    existing_pages = [p for p in (self.context.pages or []) if not p.is_closed()]
                    self.page = existing_pages[0] if existing_pages else await self.context.new_page()
        else:
            await self._recover_browser()
            if self.context:
                existing_pages = [p for p in (self.context.pages or []) if not p.is_closed()]
                self.page = existing_pages[0] if existing_pages else await self.context.new_page()

    def _bring_browser_to_foreground(self):
        """Raise Chromium window to foreground so user can see it."""
        if os.name != "nt" or self.headless:
            return
        target_pid = self._browser_pid
        if not target_pid:
            return
        try:
            import win32con
            import win32gui
            import win32process
        except Exception:
            return

        found_hwnd = None

        def _cb(hwnd, _):
            nonlocal found_hwnd
            if found_hwnd:
                return
            if not win32gui.IsWindowVisible(hwnd):
                return
            try:
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                if pid == target_pid and win32gui.GetWindowText(hwnd):
                    found_hwnd = hwnd
            except Exception:
                pass

        try:
            win32gui.EnumWindows(_cb, None)
            if found_hwnd:
                win32gui.ShowWindow(found_hwnd, win32con.SW_RESTORE)
                win32gui.SetForegroundWindow(found_hwnd)
        except Exception:
            pass

    @staticmethod
    def _is_browser_crash_error(error: Exception) -> bool:
        err_str = str(error).lower()
        crash_signatures = [
            "epipe",
            "broken pipe",
            "connection closed",
            "target page, context or browser has been closed",
            "browser has been closed",
            "target closed",
            "transport closed",
            "pipe closed",
        ]
        return any(sig in err_str for sig in crash_signatures)

    async def on_unload(self):
        """Cleanup."""
        if self.context:
            await self.context.close()
        if self.browser:
            await self.browser.close()
        if self.playwright:
            await self.playwright.stop()
        super().on_unload()

    async def execute(self, action: str, params: Dict[str, Any], context: Optional[Dict[str, Any]] = None) -> SkillResult:
        self.logger.info(f"Browser executing: {action} (Headless: {self.headless})")
        
        # Handle page recycle action (no page needed)
        if action == "recycle_page":
            await self._recycle_page()
            return SkillResult(success=True, message="Page recycled.")

        # Ensure browser is initialized lazily on first use
        if not self.context:
            if self.health() == SkillHealth.UNAVAILABLE:
                 return SkillResult(success=False, error="Browser not available.")
            await self._ensure_browser_started()
            if not self.context:
                 return SkillResult(success=False, error="Failed to initialize browser.")

        # Ensure page exists (lazy creation / crash recovery)
        try:
            await self._ensure_page()
        except Exception as e:
            if self._is_browser_crash_error(e):
                self.logger.error(f"Browser crash detected while preparing page: {e}")
                await self._recover_browser()
                return SkillResult(success=False, error="Browser crashed and was recovered. Retry the action.")
            self.logger.warning(f"Failed to prepare page for '{action}': {e}")
            return SkillResult(success=False, error=str(e))

        if not self.page:
            return SkillResult(success=False, error="Failed to create page.")

        try:
            if action in ("browse", "navigate", "go_to", "browser_navigate"):
                url = params.get('url')
                if not url: return SkillResult(success=False, error="No URL provided.")
                
                # Bring window to front so user can see the navigation
                await self.page.bring_to_front()
                self._bring_browser_to_foreground()
                
                await self.page.goto(url, wait_until="domcontentloaded", timeout=15000)
                title = await self.page.title()
                self.logger.info(f"Navigated to: {title} ({self.page.url})")
                return SkillResult(success=True, data={"title": title, "url": self.page.url})

            elif action == "youtube_search_and_play":
                query = (params.get("query") or "").strip() or "songs"
                progress_cb = params.get("_progress_cb")

                async def _notify(step_idx: int, status: str):
                    if progress_cb:
                        try:
                            res = progress_cb(step_idx, status)
                            if asyncio.iscoroutine(res):
                                await res
                        except Exception:
                            pass

                await _notify(0, "in_progress")
                await self.page.bring_to_front()
                self._bring_browser_to_foreground()

                # Step 1: Open YouTube homepage visibly and allow JS bundle to hydrate
                await self.page.goto("https://www.youtube.com", wait_until="load", timeout=30000)
                await asyncio.sleep(0.8)
                await _notify(0, "done")

                # Dismiss consent modal if present so search bar is clickable
                await _notify(1, "in_progress")
                search_selectors = (
                    'input[name="search_query"]:visible, '
                    'yt-searchbox input[role="combobox"]:visible, '
                    'yt-searchbox input[type="text"]:visible, '
                    'input#search:visible'
                )
                search_loc = self.page.locator(search_selectors).first
                searched_via_url = False
                try:
                    await search_loc.wait_for(state="visible", timeout=15000)
                except Exception:
                    for consent_sel in [
                        'button[aria-label*="Accept all"]',
                        'button[aria-label*="Reject all"]',
                        'button:has-text("Accept all")',
                        'button:has-text("Reject all")',
                    ]:
                        try:
                            btn = self.page.locator(consent_sel).first
                            if await btn.is_visible(timeout=1200):
                                await btn.click()
                                break
                        except Exception:
                            pass
                    try:
                        await search_loc.wait_for(state="visible", timeout=10000)
                    except Exception:
                        # Fallback to visible YouTube search results page rather than skipping list
                        import urllib.parse
                        search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(query)}"
                        await self.page.goto(search_url, wait_until="domcontentloaded", timeout=25000)
                        searched_via_url = True

                # Step 2: Type search query visibly and submit to show results list
                if not searched_via_url:
                    await self.page.bring_to_front()
                    self._bring_browser_to_foreground()
                    await search_loc.click()
                    await search_loc.fill("")
                    await search_loc.type(query, delay=45)
                    await asyncio.sleep(0.3)
                    await self.page.keyboard.press("Enter")

                # Wait for organic search result list to render visibly
                result_loc = self.page.locator(
                    "ytd-video-renderer a#video-title:visible, "
                    "ytd-video-renderer h3 a:visible, "
                    "yt-lockup-view-model a[href*='/watch']:visible"
                ).first
                await result_loc.wait_for(state="visible", timeout=15000)
                await _notify(1, "done")
                await _notify(2, "in_progress")
                await asyncio.sleep(1.1)  # Keep search results list clearly visible before clicking

                video_title = ((await result_loc.get_attribute("title")) or (await result_loc.inner_text()) or query).strip()

                # Step 3: Click the first result in the visible list
                await result_loc.scroll_into_view_if_needed()
                await result_loc.click()
                try:
                    await self.page.wait_for_url(re.compile(r"youtube\.com/(watch|shorts)"), timeout=8000)
                except Exception:
                    pass
                await _notify(2, "done")

                return SkillResult(
                    success=True,
                    message=f"Opened YouTube, searched for '{query}', and started playing '{video_title}', sir.",
                    data={"query": query, "title": video_title, "url": self.page.url},
                )
                
            elif action == "click":
                selector = params.get('selector') or params.get('text')
                if not selector: return SkillResult(success=False, error="No selector.")
                # If it looks like plain text (no CSS selector chars), use text selector
                if selector and not any(c in selector for c in ['.', '#', '[', '>', '~', ':']):
                    selector = f"text={selector}"
                await self.page.click(selector, timeout=5000)
                return SkillResult(success=True, message="Clicked.")
                
            elif action == "type":
                selector = params.get('selector')
                text = params.get('text')
                if not selector or not text: return SkillResult(success=False, error="Missing params.")
                await self.page.fill(selector, text)
                return SkillResult(success=True, message="Typed text.")
                
            elif action == "press_key":
                key = params.get('key')
                if not key: return SkillResult(success=False, error="No key provided.")
                await self.page.keyboard.press(key)
                return SkillResult(success=True, message=f"Pressed key: {key}")
                
            elif action in ("extract", "scrape", "extract_article"):
                selector = params.get('selector', 'body')
                clean_mode = (action == "extract_article") or bool(params.get("clean", action == "scrape"))
                if clean_mode:
                    try:
                        extracted = await self.page.evaluate(r"""() => {
                            const badSel = [
                                'nav', 'header', 'footer', 'aside', 'script', 'style', 'noscript', 'svg',
                                'form', 'button', '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
                                '[role="complementary"]', '[aria-hidden="true"]',
                                '.cookie', '#cookie', '[id*="cookie"]', '[class*="cookie"]',
                                '[class*="newsletter"]', '[class*="subscribe"]', '[class*="promo"]',
                                '[class*="sidebar"]', '[class*="footer"]', '[class*="header"]',
                                '[class*="nav"]', '[class*="menu"]', '[class*="banner"]', '[class*="ad-"]'
                            ].join(',');
                            const root = document.querySelector('article, [role="main"], main, #mw-content-text, .article-body, .post-content') || document.body;
                            if (!root) return {title: document.title || '', text: ''};
                            const clone = root.cloneNode(true);
                            clone.querySelectorAll(badSel).forEach(el => el.remove());
                            const blocks = [];
                            const seen = new Set();
                            clone.querySelectorAll('h1, h2, h3, p, li, blockquote').forEach(el => {
                                const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
                                const minLen = el.tagName.startsWith('H') ? 6 : 35;
                                if (txt.length >= minLen && !seen.has(txt)) {
                                    seen.add(txt);
                                    blocks.push(txt);
                                }
                            });
                            let joined = blocks.join('\n\n');
                            if (joined.length < 150) {
                                joined = (clone.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
                            }
                            return {title: document.title || '', text: joined.slice(0, 8000)};
                        }""")
                        text_out = (extracted.get("text") or "").strip() if isinstance(extracted, dict) else ""
                        title_out = (extracted.get("title") or "").strip() if isinstance(extracted, dict) else ""
                        if len(text_out) >= 80:
                            return SkillResult(success=True, data={"content": text_out, "title": title_out, "url": self.page.url})
                    except Exception:
                        pass
                # Fallback to standard selectors
                if action in ("scrape", "extract_article"):
                    for sel in [selector, 'article', '.content', 'main', 'body']:
                        try:
                            content = await self.page.inner_text(sel)
                            if content and len(content.strip()) > 50:
                                return SkillResult(success=True, data={"content": content[:6000]})
                        except Exception:
                            continue
                content = await self.page.inner_text('body')
                return SkillResult(success=True, data={"content": content[:3000]})
            
            elif action == "google_search":
                query = params.get('query', '')
                if not query:
                    return SkillResult(success=False, error="No search query provided.")
                url = f"https://www.google.com/search?q={query.replace(' ', '+')}"
                await self.page.bring_to_front()
                self._bring_browser_to_foreground()
                await self.page.goto(url, wait_until="domcontentloaded", timeout=15000)
                title = await self.page.title()
                self.logger.info(f"Google search: {query} -> {title}")
                return SkillResult(success=True, data={"title": title, "url": self.page.url, "query": query})
            
            elif action == "consult_ai":
                # Navigate visibly to an external web AI platform, ask one research prompt, wait for completion, and read response.
                query = (params.get('query') or '').strip()
                url = (params.get('url') or 'https://chatgpt.com').strip()
                provider = (params.get('provider') or '').strip()
                timeout_s = float(params.get('timeout_s', 45))
                if not query:
                    return SkillResult(success=False, error="No research query provided for AI consultation.")

                low_url = url.lower()
                if not provider:
                    if "gemini" in low_url:
                        provider = "Gemini"
                    elif "perplexity" in low_url:
                        provider = "Perplexity"
                    elif "claude" in low_url:
                        provider = "Claude"
                    elif "copilot" in low_url:
                        provider = "Copilot"
                    else:
                        provider = "ChatGPT"

                await self.page.bring_to_front()
                self._bring_browser_to_foreground()
                await self.page.goto(url, wait_until="domcontentloaded", timeout=22000)
                await asyncio.sleep(1.5)
                title = (await self.page.title() or "").strip()
                current_url = (self.page.url or url).lower()
                self.logger.info(f"AI consult [{provider}] page loaded: {title} ({current_url})")

                # Never attempt to solve or bypass anti-bot/CAPTCHA gates or forced login screens
                try:
                    gate_info = await self.page.evaluate(r"""() => {
                        const bodyTxt = ((document.body && document.body.innerText) || '').slice(0, 2000).toLowerCase();
                        const titleTxt = (document.title || '').toLowerCase();
                        const hasCaptcha = Boolean(
                            document.querySelector('iframe[src*="turnstile"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], #cf-turnstile, .cf-turnstile')
                        ) || /verify you are human|just a moment|checking your browser|security check|unusual traffic/.test(bodyTxt + ' ' + titleTxt);
                        return {hasCaptcha, bodyTxt, titleTxt};
                    }""")
                except Exception:
                    gate_info = {"hasCaptcha": False, "bodyTxt": "", "titleTxt": ""}

                if gate_info.get("hasCaptcha"):
                    return SkillResult(
                        success=False,
                        error=f"{provider} presented a human-verification challenge (skipped).",
                        data={"provider": provider, "url": self.page.url, "status": "verification_required"},
                    )

                if any(host in current_url for host in ("accounts.google.com", "auth0.com", "login.live.com", "/auth/login")):
                    return SkillResult(
                        success=False,
                        error=f"{provider} requires user sign-in (skipped).",
                        data={"provider": provider, "url": self.page.url, "status": "login_required"},
                    )

                # Dismiss benign promotional / cookie overlays only (never auth/captcha challenges)
                for benign_sel in [
                    "a:has-text('Stay logged out')",
                    "button:has-text('Stay logged out')",
                    "button:has-text('Got it')",
                    "button:has-text('Accept all')",
                    "button[aria-label='Close']",
                ]:
                    try:
                        loc = self.page.locator(benign_sel).first
                        if await loc.count() > 0 and await loc.is_visible(timeout=400):
                            await loc.click(timeout=1500)
                            await asyncio.sleep(0.4)
                    except Exception:
                        continue

                # Find accessible chat composer box
                composer_selectors = [
                    "div#prompt-textarea[contenteditable='true']",
                    "rich-textarea div[contenteditable='true']",
                    "div[contenteditable='true'][role='textbox']",
                    "textarea[placeholder*='Ask']:visible",
                    "textarea[placeholder*='Message']:visible",
                    "textarea[placeholder*='Enter a prompt']:visible",
                    "textarea#prompt-textarea:visible",
                    "div[contenteditable='true']:visible",
                    "textarea:visible",
                ]
                composer = None
                for sel in composer_selectors:
                    try:
                        loc = self.page.locator(sel).first
                        if await loc.count() > 0 and await loc.is_visible(timeout=900):
                            composer = loc
                            break
                    except Exception:
                        continue

                if composer is None:
                    return SkillResult(
                        success=False,
                        error=f"{provider} chat input is not accessible without sign-in.",
                        data={"provider": provider, "url": self.page.url, "status": "login_required"},
                    )

                # Strict provider-specific assistant response selectors (avoid matching user prompts or starter cards)
                if "gemini" in low_url:
                    response_selectors = [
                        "model-response message-content",
                        "model-response .model-response-text",
                        "model-response .markdown",
                        ".response-container-content message-content",
                    ]
                    streaming_selectors = [
                        "button[aria-label*='Stop']",
                        "mat-icon:has-text('stop')",
                        "button.stop",
                        "[data-is-streaming='true']",
                    ]
                elif "perplexity" in low_url:
                    response_selectors = [
                        "[data-testid='answer-text']",
                        "[data-testid='thread-answer'] .prose",
                        "main .prose",
                    ]
                    streaming_selectors = [
                        "button[aria-label*='Stop']",
                        "button[data-testid='stop-button']",
                    ]
                elif "chatgpt" in low_url or "openai" in low_url:
                    response_selectors = [
                        "[data-message-author-role='assistant'] .markdown",
                        "[data-message-author-role='assistant']",
                    ]
                    streaming_selectors = [
                        "button[data-testid='stop-button']",
                        ".result-streaming",
                    ]
                else:
                    response_selectors = [
                        "[data-message-author-role='assistant'] .markdown",
                        "model-response message-content",
                        "[data-testid='answer-text']",
                    ]
                    streaming_selectors = [
                        "button[data-testid='stop-button']",
                        "button[aria-label*='Stop']",
                    ]

                pre_counts = {}
                for rsel in response_selectors:
                    try:
                        pre_counts[rsel] = await self.page.locator(rsel).count()
                    except Exception:
                        pre_counts[rsel] = 0

                # Enter query and send
                await composer.click(timeout=3000)
                await asyncio.sleep(0.2)
                tag = await composer.evaluate("el => el.tagName.toLowerCase()")
                if tag in ("textarea", "input"):
                    await composer.fill(query, timeout=8000)
                else:
                    await composer.type(query, delay=10, timeout=15000)

                sent = False
                for sbtn in [
                    "button[data-testid='send-button']:not([disabled])",
                    "button[aria-label='Send prompt']:not([disabled])",
                    "button[aria-label='Send message']:not([disabled])",
                    "button[aria-label='Submit']:not([disabled])",
                    "button.send-button:not([disabled])",
                ]:
                    try:
                        btn = self.page.locator(sbtn).first
                        if await btn.count() > 0 and await btn.is_visible(timeout=500):
                            await btn.click(timeout=2000)
                            sent = True
                            break
                    except Exception:
                        continue
                if not sent:
                    await self.page.keyboard.press("Enter")

                def _is_prompt_echo_or_starter(txt: str) -> bool:
                    low_t = " ".join((txt or "").split()).lower()
                    low_q = " ".join(query.split()).lower()
                    if not low_t:
                        return True
                    if low_t.startswith("prompt:") or "compare [product a]" in low_t:
                        return True
                    if low_q[:45] in low_t and len(low_t) < len(low_q) + 90:
                        return True
                    return False

                # Wait for streaming response to finish and text to stabilize
                deadline = time.time() + timeout_s
                last_txt = ""
                stable_hits = 0
                best_txt = ""
                await asyncio.sleep(3.0)

                while time.time() < deadline:
                    try:
                        blocked_now = await self.page.evaluate(r"""() => {
                            const b = ((document.body && document.body.innerText) || '').slice(0, 1200).toLowerCase();
                            return /log in to continue|sign in to continue|verify you are human|create an account to continue/.test(b);
                        }""")
                        if blocked_now and len(best_txt) < 80:
                            return SkillResult(
                                success=False,
                                error=f"{provider} requested login or verification after submit.",
                                data={"provider": provider, "url": self.page.url, "status": "login_required"},
                            )
                    except Exception:
                        pass

                    is_streaming = False
                    for st_sel in streaming_selectors:
                        try:
                            sl = self.page.locator(st_sel).first
                            if await sl.count() > 0 and await sl.is_visible(timeout=250):
                                is_streaming = True
                                break
                        except Exception:
                            continue

                    candidate_txt = ""
                    for rsel in response_selectors:
                        try:
                            loc = self.page.locator(rsel)
                            cnt = await loc.count()
                            if cnt > pre_counts.get(rsel, 0) and cnt > 0:
                                txt = (await loc.nth(cnt - 1).inner_text() or "").strip()
                                if txt and not _is_prompt_echo_or_starter(txt) and len(txt) > len(candidate_txt):
                                    candidate_txt = txt
                        except Exception:
                            continue

                    cleaned = " ".join(candidate_txt.split())
                    if len(cleaned) >= 100:
                        best_txt = candidate_txt
                        if is_streaming:
                            stable_hits = 0
                            last_txt = cleaned
                        elif cleaned == last_txt:
                            stable_hits += 1
                            if stable_hits >= 2:
                                break
                        else:
                            last_txt = cleaned
                            stable_hits = 0
                    elif is_streaming:
                        stable_hits = 0
                    await asyncio.sleep(1.2)

                if len(best_txt.strip()) < 80 or _is_prompt_echo_or_starter(best_txt):
                    return SkillResult(
                        success=False,
                        error=f"{provider} did not produce a complete answer before timeout.",
                        data={"provider": provider, "url": self.page.url, "status": "no_response"},
                    )

                return SkillResult(
                    success=True,
                    data={
                        "provider": provider,
                        "url": self.page.url,
                        "query": query,
                        "response": best_txt[:6000],
                        "status": "completed",
                    },
                    message=f"Consulted {provider} on {query[:60]}",
                )

            elif action == "browser_chat_loop":
                # Sustained interaction loop
                duration_str = params.get('duration', '10m') # e.g. "10m", "5m"
                topic = params.get('topic', 'general')
                
                # Parse duration
                import re
                match = re.search(r"(\d+)", duration_str)
                minutes = int(match.group(1)) if match else 10
                requested_seconds = minutes * 60
                mission_started_at = time.time()
                hard_stop_time = mission_started_at + requested_seconds
                
                self.logger.info(f"Starting chat loop for {minutes} minutes on topic: {topic}")

                # Count pre-existing assistant messages so we only react to NEW ones
                pre_existing_count = 0
                try:
                    pre_existing_count = await self.page.locator("[data-message-author-role='assistant']").count()
                    self.logger.info(f"Pre-existing assistant messages on page: {pre_existing_count}")
                except Exception:
                    pass
                
                conversation_log = []
                last_response = ""
                seen_responses = set()
                total_messages_sent = 0
                total_responses_read = 0
                first_exchange_at = None
                last_exchange_at = None
                last_unsent_attempt_at = 0.0
                unsent_resend_cooldown = 12.0
                blocked_modal_hits = 0
                consecutive_send_failures = 0
                max_consecutive_send_failures = 8

                def _timestamp() -> str:
                    return time.strftime("%Y-%m-%d %H:%M:%S")

                async def _dismiss_blocking_overlays() -> bool:
                    nonlocal blocked_modal_hits
                    overlay_selectors = [
                        "#modal-no-auth-rate-limit",
                        "[data-testid='modal-no-auth-rate-limit']",
                        "div[data-state='open'] #modal-no-auth-rate-limit",
                    ]
                    visible_overlay = False

                    for selector in overlay_selectors:
                        loc = self.page.locator(selector)
                        try:
                            if await loc.count() > 0 and await loc.first.is_visible(timeout=500):
                                visible_overlay = True
                                break
                        except Exception:
                            continue

                    if not visible_overlay:
                        return False

                    blocked_modal_hits += 1
                    self.logger.warning("Detected ChatGPT auth/rate-limit modal. Attempting dismissal...")

                    close_candidates = [
                        self.page.locator("#modal-no-auth-rate-limit button[aria-label='Close']"),
                        self.page.locator("#modal-no-auth-rate-limit button:has-text('Close')"),
                        self.page.locator("#modal-no-auth-rate-limit button:has-text('Continue')"),
                        self.page.locator("#modal-no-auth-rate-limit button:has-text('Got it')"),
                        self.page.locator("button[aria-label='Close']"),
                    ]
                    for candidate in close_candidates:
                        try:
                            if await candidate.count() > 0 and await candidate.first.is_visible(timeout=400):
                                await candidate.first.click(timeout=1500)
                                await asyncio.sleep(0.5)
                                break
                        except Exception:
                            continue

                    try:
                        await self.page.keyboard.press("Escape")
                        await asyncio.sleep(0.2)
                    except Exception:
                        pass

                    return True

                async def _find_input_box():
                    selectors = [
                        "div#prompt-textarea[contenteditable='true']",
                        "#prompt-textarea[contenteditable='true']",
                        "div[contenteditable='true'][role='textbox']",
                        "textarea#prompt-textarea:visible",
                        "textarea[data-id='root']:visible",
                        "textarea:visible",
                    ]
                    for selector in selectors:
                        loc = self.page.locator(selector)
                        if await loc.count() == 0:
                            continue
                        candidate = loc.first
                        try:
                            if await candidate.is_visible(timeout=1000):
                                return candidate
                        except Exception:
                            continue
                    return None

                async def _read_input_text(input_box):
                    tag = await input_box.evaluate("el => el.tagName.toLowerCase()")
                    if tag in ["textarea", "input"]:
                        return await input_box.input_value()
                    return (await input_box.inner_text()) or ""

                async def _send_message(message: str) -> bool:
                    await _dismiss_blocking_overlays()
                    input_box = await _find_input_box()
                    if not input_box:
                        self.logger.warning("Could not find a visible chat input box.")
                        return False

                    clicked = False
                    for _ in range(2):
                        try:
                            await input_box.click(timeout=3000)
                            clicked = True
                            break
                        except Exception:
                            await _dismiss_blocking_overlays()
                            await asyncio.sleep(0.3)
                    if not clicked:
                        self.logger.warning("Unable to focus chat input because UI is blocked.")
                        return False

                    await asyncio.sleep(0.1)

                    existing_text = (await _read_input_text(input_box)).strip()
                    if existing_text:
                        await self.page.keyboard.press("Control+A")
                        await self.page.keyboard.press("Backspace")
                        await asyncio.sleep(0.1)

                    tag = await input_box.evaluate("el => el.tagName.toLowerCase()")
                    if tag in ["textarea", "input"]:
                        await input_box.fill(message, timeout=8000)
                    else:
                        await input_box.type(message, delay=10, timeout=10000)

                    send_btn = self.page.locator("button[data-testid='send-button']:not([disabled])").or_(
                        self.page.locator("button[aria-label='Send prompt']:not([disabled])")
                    ).first

                    sent = False
                    try:
                        if await send_btn.count() > 0 and await send_btn.is_visible(timeout=800):
                            await send_btn.click(timeout=2000)
                            sent = True
                    except Exception:
                        pass

                    if not sent:
                        try:
                            await self.page.keyboard.press("Enter")
                        except Exception:
                            return False

                    await asyncio.sleep(1.0)
                    post_text = (await _read_input_text(input_box)).strip()
                    if post_text and post_text == message.strip():
                        await _dismiss_blocking_overlays()
                        retry_btn = self.page.locator("button[data-testid='send-button']:not([disabled])").or_(
                            self.page.locator("button[aria-label='Send prompt']:not([disabled])")
                        ).first
                        try:
                            if await retry_btn.count() > 0 and await retry_btn.is_visible(timeout=800):
                                await retry_btn.click(timeout=2000)
                                await asyncio.sleep(0.8)
                        except Exception:
                            pass

                        post_text = (await _read_input_text(input_box)).strip()
                        if post_text and post_text == message.strip():
                            return False

                    return True

                def _build_follow_up(latest_response: str, topic_seed: str) -> str:
                    cleaned = " ".join(latest_response.split())
                    # Always anchor follow-ups to the original topic so the conversation stays on track
                    topic_hint = topic_seed[:60].strip() if topic_seed else "the topic"
                    if cleaned and len(cleaned) > 30:
                        cue = cleaned[:80]
                        return (
                            f"Continuing our discussion about {topic_hint}: "
                            f"Go deeper on: {cue}. Give a concrete example or data point."
                        )[:250]
                    else:
                        return (
                            f"Tell me more about {topic_hint}. "
                            f"Include a specific example, fact, or comparison."
                        )[:250]
                
                self.clear_cancel()
                while time.time() < hard_stop_time and not self._cancel_requested:
                    try:
                        await _dismiss_blocking_overlays()

                        # 0. Handle Cookie Banners / Popups (Inside loop to catch late loaders)
                        try:
                            cookie_selector_strategies = [
                                self.page.get_by_role("button", name="Accept all"),
                                self.page.get_by_role("button", name="Accept"),
                                self.page.locator("button:has-text('Accept all')"),
                                self.page.locator("button:has-text('Accept')"),
                                self.page.locator("#onetrust-accept-btn-handler"),
                                self.page.get_by_text("Accept all", exact=True),
                                self.page.get_by_text("Reject non-essential")
                            ]
                            
                            for btn in cookie_selector_strategies:
                                if await btn.count() > 0 and await btn.first.is_visible():
                                    self.logger.info(f"Dismissing cookie banner...")
                                    await btn.first.click(timeout=2000)
                                    await asyncio.sleep(2)
                                    break
                        except:
                            pass

                        # 0.5 Ensure previous text is sent if anything is still in the composer
                        try:
                            input_box = await _find_input_box()
                            if input_box:
                                val = (await _read_input_text(input_box)).strip()
                                now_ts = time.time()
                                if len(val) > 5 and (now_ts - last_unsent_attempt_at) >= unsent_resend_cooldown:
                                    self.logger.info(f"Found unsent text ({len(val)} chars). Sending...")
                                    last_unsent_attempt_at = now_ts
                                    if await _send_message(val):
                                        total_messages_sent += 1
                                        conversation_log.append({"role": "user", "text": val, "ts": _timestamp()})
                                        if not first_exchange_at:
                                            first_exchange_at = now_ts
                                        last_exchange_at = now_ts
                                    else:
                                        consecutive_send_failures += 1
                        except Exception:
                            pass

                        # 1. Read latest response (only NEW messages after our first send)
                        try:
                            assistant_msgs = self.page.locator("[data-message-author-role='assistant'] .markdown")
                            count = await assistant_msgs.count()
                            if count > pre_existing_count and count > 0:
                                current_response = await assistant_msgs.nth(count - 1).inner_text()
                            elif count > 0 and pre_existing_count == 0:
                                current_response = await assistant_msgs.nth(count - 1).inner_text()
                            else:
                                # No new messages yet — check raw blocks as fallback
                                assistant_blocks = self.page.locator("[data-message-author-role='assistant']")
                                block_count = await assistant_blocks.count()
                                if block_count > pre_existing_count:
                                    current_response = await assistant_blocks.nth(block_count - 1).inner_text()
                                else:
                                    current_response = ""
                                
                            # Fallback if specific selectors fail but body is readable
                            if not current_response:
                                content = await self.page.inner_text("body")
                                lines = [l.strip() for l in content.split('\n') if len(l.strip()) > 30]
                                lines = [l for l in lines if "ChatGPT can make mistakes" not in l and "cookie" not in l.lower()]
                                current_response = lines[-1] if lines else ""
                        except:
                            current_response = ""

                        normalized = " ".join(current_response.split())
                        lower_norm = normalized.lower()
                        skip_phrases = [
                            "got an idea?",
                            "chatgpt can make mistakes",
                            "by messaging chatgpt",
                            "is generating a response",
                        ]
                        if any(phrase in lower_norm for phrase in skip_phrases):
                            await asyncio.sleep(4)
                            continue

                        if (not normalized) or len(normalized) < 20 or normalized == last_response or normalized in seen_responses:
                            await asyncio.sleep(5)
                            continue
                            
                        last_response = normalized
                        seen_responses.add(normalized)
                        total_responses_read += 1
                        conversation_log.append({"role": "assistant", "text": normalized, "ts": _timestamp()})
                        now_ts = time.time()
                        if not first_exchange_at:
                            first_exchange_at = now_ts
                        last_exchange_at = now_ts
                        self.logger.info(f"Read AI response: {normalized[:80]}...")
                        
                        # 2. Reply
                        reply = _build_follow_up(normalized, topic)
                        self.logger.info(f"Typing reply...")

                        sent_ok = await _send_message(reply)
                        if not sent_ok:
                            consecutive_send_failures += 1
                            self.logger.warning("Skipping this loop cycle because reply could not be sent.")
                            if consecutive_send_failures >= max_consecutive_send_failures:
                                self.logger.warning("Too many consecutive send failures. Continuing until time limit with backoff.")
                                consecutive_send_failures = 0
                                await asyncio.sleep(8)
                                continue
                            await asyncio.sleep(4)
                            continue

                        consecutive_send_failures = 0
                        total_messages_sent += 1
                        conversation_log.append({"role": "user", "text": reply, "ts": _timestamp()})
                        now_ts = time.time()
                        if not first_exchange_at:
                            first_exchange_at = now_ts
                        last_exchange_at = now_ts

                        if first_exchange_at and last_exchange_at:
                            active_span = last_exchange_at - first_exchange_at
                            if active_span >= requested_seconds:
                                self.logger.info("Active conversation target reached.")
                                break
                        
                    except Exception as e:
                        self.logger.error(f"Error in chat loop: {e}")
                        await asyncio.sleep(5)

                mission_ended_at = time.time()
                active_span = 0
                if first_exchange_at and last_exchange_at and last_exchange_at >= first_exchange_at:
                    active_span = int(last_exchange_at - first_exchange_at)
                elapsed_total = int(mission_ended_at - mission_started_at)

                lines = []
                lines.append("# Browser Chat Mission Report")
                lines.append("")
                lines.append(f"Generated: {_timestamp()}")
                lines.append(f"Topic: {topic}")
                lines.append(f"Requested duration: {minutes} minutes")
                lines.append(f"Total runtime: {elapsed_total} sec")
                lines.append(f"Active conversation span: {active_span} sec")
                lines.append(f"User messages sent: {total_messages_sent}")
                lines.append(f"Assistant responses captured: {total_responses_read}")
                lines.append(f"Blocking modal detections: {blocked_modal_hits}")
                lines.append("")
                lines.append("## Transcript")
                lines.append("")

                for turn in conversation_log:
                    role = turn.get("role", "unknown").upper()
                    ts = turn.get("ts", "")
                    text = turn.get("text", "")
                    lines.append(f"### {role} ({ts})")
                    lines.append("")
                    lines.append(text)
                    lines.append("")

                transcript_content = "\n".join(lines).strip()

                from pathlib import Path
                mission_dir = Path("agent/data/missions")
                mission_dir.mkdir(parents=True, exist_ok=True)
                filename = f"browser_chat_report_{int(time.time())}.md"
                report_path = mission_dir / filename
                with open(report_path, "w", encoding="utf-8") as report_file:
                    report_file.write(transcript_content)

                active_ratio = (active_span / requested_seconds) if requested_seconds > 0 else 1.0
                completion_status = "complete" if active_ratio >= 0.95 else "partial"

                return SkillResult(
                    success=True,
                    message=f"Chat loop finished ({completion_status}) after {minutes} minutes.",
                    data={
                        "content": transcript_content,
                        "report_path": str(report_path),
                        "completion_status": completion_status,
                        "active_span_seconds": active_span,
                        "requested_seconds": requested_seconds,
                        "total_messages_sent": total_messages_sent,
                        "total_responses_read": total_responses_read,
                    },
                )
        
        except Exception as e:
            # Detect fatal Playwright/browser crashes (EPIPE, connection closed, etc.)
            if self._is_browser_crash_error(e):
                self.logger.error(f"Browser crash detected during '{action}': {e}")
                await self._recover_browser()
                return SkillResult(success=False, error=f"Browser crashed and was recovered. Retry the action.")
            self.logger.warning(f"Browser action '{action}' failed: {e}")
            return SkillResult(success=False, error=str(e))
            
        return SkillResult(success=False, error=f"Unknown action: {action}")
