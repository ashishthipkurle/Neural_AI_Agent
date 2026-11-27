import asyncio
import json
import logging
import os
import re
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import quote_plus, urlparse, urlunparse

from agent.skills.base_skill import BaseSkill, SkillManifest, SkillResult
from agent.memory.personal_memory import PersonalMemoryManager

# Try imports separately for robustness
try:
    from ddgs import DDGS
except ImportError:
    try:
        from duckduckgo_search import DDGS
    except ImportError:
        DDGS = None

try:
    from bs4 import BeautifulSoup
except ImportError:
    BeautifulSoup = None

try:
    import requests
except ImportError:
    requests = None


class DeepResearchSkill(BaseSkill):
    """
    Deep Research Engine v2:
    1. Canonicalizes topic (Wikipedia suggestion + tight 1-4 word LLM spellcheck) and builds
       strictly topic-anchored search queries (never placeholder LLM schema text).
    2. Crawls 6+ relevant, topic-verified websites visibly in Chromium + HTTP fallback, filtering
       out Cloudflare/captcha gates, unrelated template dumps, and nav/cookie chrome.
    3. Consults accessible external AI platforms (Perplexity, ChatGPT, Gemini) visibly, waiting
       until streaming finishes cleanly and skipping auth/captcha walls without bypass.
    4. Synthesizes an executive, consulting-grade Markdown report grounded strictly in verified sources.
    """

    DEFAULT_AI_PLATFORMS = (
        {"name": "Perplexity", "url": "https://www.perplexity.ai"},
        {"name": "ChatGPT", "url": "https://chatgpt.com"},
        {"name": "Gemini", "url": "https://gemini.google.com"},
    )

    _STOP_TERMS = {
        "the", "of", "and", "for", "on", "in", "to", "a", "an", "about", "regarding",
        "cars", "car", "news", "latest", "overview", "analysis", "report", "guide",
        "best", "top", "new", "vs", "review", "reviews", "how", "what", "why",
    }

    _BLOCKED_DOMAINS = {
        "cnn.com",
        "nbcnews.com",
        "zoominfo.com",
        "rocketreach.co",
        "facebook.com",
        "instagram.com",
        "tiktok.com",
        "pinterest.com",
        "indeed.com",
        "glassdoor.com",
        "scribd.com",
        "slideshare.net",
        "uicreative.net",
        "liveplan.com",
    }

    _CHALLENGE_MARKERS = (
        "additional verification required",
        "ray id",
        "just a moment",
        "checking your browser",
        "troubleshooting cloudflare",
        "enable javascript and cookies",
        "verify you are human",
        "attention required! | cloudflare",
        "recommendeddownload to read ad-free",
        "download to read ad-free",
        "sign in to continue",
        "log in to continue",
        "create an account to continue",
    )

    _PROMPT_LEAK_MARKERS = (
        "one crisp multi-part question",
        "company/subject overview",
        "3-4 concise executive sentences",
        "1 concise paragraph summarizing",
        "compare [product a]",
        "research dossier",
        "covering competitors, expert reviews",
        "covering models, specs, pricing",
    )

    def __init__(
        self,
        config: Dict[str, Any],
        personal_memory: PersonalMemoryManager,
        llm_runtime: Any = None,
    ):
        self._name = "deep_research"
        super().__init__()
        self.config = config or {}
        self.memory = personal_memory
        self.llm_runtime = llm_runtime

    @property
    def name(self) -> str:
        return self._name

    @property
    def manifest(self) -> SkillManifest:
        return SkillManifest(
            name=self.name,
            version="2.1.0",
            description="Autonomous multi-site and multi-AI deep research with executive synthesis.",
            actions=["deep_research"],
            requires=["duckduckgo-search", "requests"],
            permissions=["network"],
        )

    def can_handle(self, intent: str, context: Optional[Dict] = None) -> float:
        text = intent.lower() if isinstance(intent, str) else str(intent).lower()
        keywords = ["research", "investigate", "analyze", "deep dive", "find out about"]
        if any(k in text for k in keywords):
            return 0.9
        return 0.0

    def set_skill_router(self, router: Any):
        """Inject skill router for accessing browser/other skills."""
        self.skill_router = router

    def _get_browser(self):
        if hasattr(self, "skill_router") and self.skill_router:
            return self.skill_router.skills.get("browser")
        return None

    async def _emit_progress(self, progress_cb: Optional[Callable], msg: str) -> None:
        self.logger.info(msg)
        if not progress_cb:
            return
        try:
            res = progress_cb(msg)
            if asyncio.iscoroutine(res):
                await res
        except Exception:
            pass

    # ==================== MAIN EXECUTION ====================

    async def execute(
        self,
        action: str,
        params: Dict[str, Any],
        context: Optional[Dict[str, Any]] = None,
    ) -> SkillResult:
        if action != "deep_research":
            return SkillResult(success=False, error=f"Unknown action: {action}")

        raw_topic = (params.get("topic") or params.get("query") or "").strip()
        if not raw_topic:
            return SkillResult(success=False, error="No topic provided for research.")

        progress_cb = params.get("progress_cb")
        await self._emit_progress(progress_cb, f"Planning multi-source research on '{raw_topic}'...")

        try:
            plan = await self._create_research_plan_async(raw_topic)
            canonical_topic = plan.get("canonical_topic") or self._format_title_case(raw_topic)
            queries = plan.get("queries") or [canonical_topic]
            ai_prompt = plan.get("ai_prompt") or self._default_ai_prompt(canonical_topic)

            await self._emit_progress(
                progress_cb,
                f"Exploring authoritative websites on '{canonical_topic}'...",
            )

            sources = await self._execute_search_round(
                queries[:4],
                canonical_topic=canonical_topic,
                raw_topic=raw_topic,
                max_sites=int(params.get("max_sites", 6)),
                progress_cb=progress_cb,
            )

            consult_ais = bool(
                params.get(
                    "consult_ais",
                    self.config.get("research", {}).get("consult_ai_platforms", True),
                )
            )
            ai_consultations: List[Dict[str, Any]] = []
            if consult_ais and self._get_browser():
                await self._emit_progress(
                    progress_cb,
                    f"Consulting external AI agents on '{canonical_topic}'...",
                )
                ai_consultations = await self._consult_external_ai_agents(
                    ai_prompt,
                    canonical_topic=canonical_topic,
                    progress_cb=progress_cb,
                )

            await self._emit_progress(
                progress_cb,
                f"Synthesizing findings from {len(sources)} websites and external AI insights...",
            )
            report_data = await self._synthesize_findings_async(
                canonical_topic=canonical_topic,
                raw_topic=raw_topic,
                sources=sources,
                ai_consultations=ai_consultations,
            )

            output_path = params.get("output_path")
            report_path = self.generate_report(report_data, output_path=output_path)

            exec_summary = report_data.get("executive_summary", "Research completed.")
            takeaways = report_data.get("key_takeaways") or []
            completed_ais = [c["provider"] for c in ai_consultations if c.get("status") == "completed"]
            citations = [
                f"- {item.get('title', 'Source')} ({item.get('domain', '')}): {item.get('url', '')}"
                for item in sources[:6]
            ]
            sources_text = "\n".join(citations) if citations else "No external URLs recorded."
            rich_msg = (
                f"Research on '{canonical_topic}':\n\n{exec_summary}\n\n"
                f"Key sources ({len(sources)} sites):\n{sources_text}"
            )

            return SkillResult(
                success=True,
                data={
                    "status": "completed",
                    "canonical_topic": canonical_topic,
                    "report_path": report_path,
                    "summary": exec_summary,
                    "key_takeaways": takeaways,
                    "sources_count": len(sources),
                    "ai_consulted": completed_ais,
                    "ai_consultations": ai_consultations,
                },
                message=rich_msg,
            )
        except Exception as e:
            self.logger.error(f"Research failed: {e}", exc_info=True)
            return SkillResult(success=False, error=str(e))

    # ==================== STAGE 1: TOPIC CANONICALIZATION & DETERMINISTIC PLANNING ====================

    @staticmethod
    def _format_title_case(text: str) -> str:
        words = [w for w in re.split(r"\s+", (text or "").strip()) if w]
        minor = {"of", "and", "in", "on", "for", "the", "a", "an", "to", "vs"}
        out = []
        for idx, w in enumerate(words):
            if idx > 0 and w.lower() in minor:
                out.append(w.lower())
            elif w.isupper() and len(w) <= 5:
                out.append(w)
            else:
                out.append(w[0].upper() + w[1:].lower())
        return " ".join(out) or "Research Topic"

    @classmethod
    def _core_subject_terms(cls, canonical_topic: str, raw_topic: str = "") -> List[str]:
        """Extract key subject terms required for website relevance validation."""
        tokens = re.findall(r"[a-z0-9]{3,}", f"{canonical_topic} {raw_topic}".lower())
        core = [t for t in tokens if t not in cls._STOP_TERMS]
        if core:
            return list(dict.fromkeys(core))
        fallback = re.findall(r"[a-z0-9]{3,}", (canonical_topic or raw_topic).lower())
        return list(dict.fromkeys(fallback))

    @staticmethod
    def _default_ai_prompt(topic: str) -> str:
        return (
            f"Provide a structured expert briefing on {topic}: "
            f"(1) Overview and background, "
            f"(2) Key current models or entities with verified specifications and pricing, "
            f"(3) Major competitors and strengths/limitations, "
            f"(4) Recent 2025-2026 developments and strategic outlook."
        )

    def _create_research_plan(self, topic: str) -> Dict[str, Any]:
        """Deterministic topic-anchored research plan (never relies on raw schema placeholders)."""
        canonical = self._format_title_case(topic)
        return {
            "canonical_topic": canonical,
            "queries": [
                f"{canonical} wikipedia history models specifications",
                f"{canonical} current lineup models specs horsepower pricing",
                f"{canonical} expert reviews competitors comparison",
                f"{canonical} latest news 2025 2026",
            ],
            "questions": [
                f"What is {canonical} and its core positioning?",
                f"What are the standout models, specifications, or metrics of {canonical}?",
                f"How does {canonical} compare against competitors and what is the latest news?",
            ],
            "ai_prompt": self._default_ai_prompt(canonical),
        }

    def _wikipedia_spelling_and_intro(self, query: str) -> Tuple[Optional[str], Optional[Dict[str, Any]]]:
        """Use Wikipedia search API to fix typos and fetch the top matching encyclopedia article in ranked order."""
        if not requests:
            return None, None
        try:
            api = "https://en.wikipedia.org/w/api.php"
            headers = {"User-Agent": "IndraResearchAgent/2.1 (Research Engine)"}
            resp = requests.get(
                api,
                params={
                    "action": "query",
                    "format": "json",
                    "list": "search",
                    "srsearch": query,
                    "srlimit": 4,
                    "srinfo": "suggestion",
                },
                headers=headers,
                timeout=8,
            )
            if resp.status_code != 200:
                return None, None
            payload = resp.json().get("query", {})
            suggestion = (payload.get("searchinfo") or {}).get("suggestion")
            items = payload.get("search") or []

            # Re-search Wikipedia with suggested spelling so we get canonical entity articles (e.g. "Ferrari", not random race pages)
            if suggestion:
                sugg_resp = requests.get(
                    api,
                    params={
                        "action": "query",
                        "format": "json",
                        "list": "search",
                        "srsearch": suggestion,
                        "srlimit": 4,
                    },
                    headers=headers,
                    timeout=8,
                )
                if sugg_resp.status_code == 200:
                    sugg_items = sugg_resp.json().get("query", {}).get("search") or []
                    if sugg_items:
                        items = sugg_items

            # Also probe the root non-generic word directly (e.g. "ferrari") to locate the primary brand/subject page
            clean_probe = suggestion or query
            root_tokens = self._core_subject_terms(clean_probe)
            suggested_topic = self._format_title_case(suggestion) if suggestion else None
            if not suggested_topic and items:
                first_t = items[0].get("title", "")
                if first_t:
                    suggested_topic = first_t

            # Re-rank Wikipedia items to prefer direct subject titles over narrow sub-events like "2006 German Grand Prix"
            ordered_titles: List[str] = []
            for tok in root_tokens[:1]:
                for it in items:
                    t = it.get("title", "")
                    if t and tok in t.lower() and t not in ordered_titles:
                        ordered_titles.append(t)
            for it in items:
                t = it.get("title", "")
                if t and t not in ordered_titles:
                    ordered_titles.append(t)

            if suggested_topic and root_tokens:
                # Preserve helpful descriptor like "Cars" if user asked "farrari cars" and suggestion dropped or kept it cleanly
                if "car" in query.lower() and "car" not in suggested_topic.lower() and len(suggested_topic.split()) <= 2:
                    suggested_topic = f"{suggested_topic} Cars"

            if not ordered_titles:
                return suggested_topic, None

            ext_resp = requests.get(
                api,
                params={
                    "action": "query",
                    "format": "json",
                    "titles": "|".join(ordered_titles[:3]),
                    "prop": "extracts",
                    "explaintext": True,
                    "exintro": True,
                    "exchars": 3000,
                },
                headers=headers,
                timeout=8,
            )
            if ext_resp.status_code != 200:
                return suggested_topic, None

            pages = ext_resp.json().get("query", {}).get("pages", {})
            by_title = {pinfo.get("title", ""): pinfo for pinfo in pages.values() if pinfo.get("title")}

            for title in ordered_titles[:3]:
                pinfo = by_title.get(title)
                if not pinfo:
                    continue
                ext = (pinfo.get("extract") or "").strip()
                if len(ext) < 120:
                    continue
                # Skip unrelated sub-event pages if root term isn't prominent
                if root_tokens and not any(tok in title.lower() or ext.lower().count(tok) >= 2 for tok in root_tokens):
                    continue
                return suggested_topic, {
                    "title": f"{title} — Wikipedia",
                    "url": f"https://en.wikipedia.org/wiki/{quote_plus(title.replace(' ', '_'))}",
                    "domain": "en.wikipedia.org",
                    "snippet": self._clean_scraped_text(ext),
                    "query": f"{suggested_topic or query} overview",
                    "source_type": "Encyclopedia / Reference",
                }
            return suggested_topic, None
        except Exception as exc:
            self.logger.debug(f"Wikipedia probe skipped: {exc}")
            return None, None

    async def _llm_correct_topic(self, raw_topic: str) -> Optional[str]:
        """Ask local LLM strictly to fix spelling of a 1-5 word topic (no multi-field templates)."""
        if not self.llm_runtime:
            return None
        try:
            raw = await asyncio.to_thread(
                self.llm_runtime.chat,
                "Fix spelling/typos only. Reply with ONLY the corrected topic phrase (1 to 6 words), no quotes, no extra words.",
                raw_topic,
            )
            cand = re.sub(r"[\"'`.\n\r:]+", " ", (raw or "")).strip()
            words = cand.split()
            if 1 <= len(words) <= 6 and not self._looks_like_prompt_leak(cand):
                return self._format_title_case(cand)
        except Exception:
            pass
        return None

    async def _call_llm_json(self, system_prompt: str, user_prompt: str) -> Optional[Dict[str, Any]]:
        if not self.llm_runtime:
            return None
        try:
            raw = await asyncio.to_thread(self.llm_runtime.chat, system_prompt, user_prompt)
            if not raw or raw.startswith("Error"):
                return None
            match = re.search(r"\{[\s\S]*\}", raw)
            if not match:
                return None
            parsed = json.loads(match.group(0))
            return parsed if isinstance(parsed, dict) else None
        except Exception as exc:
            self.logger.debug(f"LLM JSON call skipped/fallback: {exc}")
            return None

    async def _create_research_plan_async(self, topic: str) -> Dict[str, Any]:
        """Resolve clean canonical topic spelling and build guaranteed topic-anchored queries."""
        wiki_topic, wiki_seed = await asyncio.to_thread(self._wikipedia_spelling_and_intro, topic)
        self._wiki_seed = wiki_seed

        canonical = wiki_topic or await self._llm_correct_topic(topic) or self._format_title_case(topic)

        # Build deterministic topic-anchored queries (never let small local LLMs invent off-topic search strings)
        plan = self._create_research_plan(canonical)

        # Optionally let a strong LLM enhance queries ONLY if every returned query strictly contains the core subject
        core_terms = self._core_subject_terms(canonical, topic)
        if self.llm_runtime and core_terms:
            llm_plan = await self._call_llm_json(
                "Output valid JSON only with clean web search queries for the exact topic.",
                f'Topic: "{canonical}"\nReturn JSON: {{"canonical_topic": "{canonical}", "queries": ["...", "...", "...", "..."]}}',
            )
            if llm_plan:
                cand_topic = (llm_plan.get("canonical_topic") or "").strip()
                if cand_topic and len(cand_topic.split()) <= 6 and not self._looks_like_prompt_leak(cand_topic):
                    canonical = self._format_title_case(cand_topic)
                cand_q = llm_plan.get("queries")
                if isinstance(cand_q, list):
                    valid_q = [
                        str(q).strip()
                        for q in cand_q
                        if isinstance(q, str)
                        and len(str(q).strip()) >= 6
                        and not self._looks_like_prompt_leak(str(q))
                        and any(ct in str(q).lower() for ct in core_terms)
                    ]
                    if len(valid_q) >= 3:
                        plan["queries"] = valid_q[:4]

        plan["canonical_topic"] = canonical
        plan["ai_prompt"] = self._default_ai_prompt(canonical)
        return plan

    # ==================== STAGE 2: MULTI-SITE SEARCH & RELEVANCE-GATED SCRAPING ====================

    @staticmethod
    def _canonical_url(url: str) -> str:
        try:
            p = urlparse(url.strip())
            clean_q = "&".join(
                kv for kv in (p.query or "").split("&")
                if kv and not kv.lower().startswith(("utm_", "fbclid=", "gclid=", "ref="))
            )
            return urlunparse((p.scheme.lower(), p.netloc.lower(), p.path.rstrip("/") or "/", "", clean_q, ""))
        except Exception:
            return url.strip()

    @staticmethod
    def _extract_domain(url: str) -> str:
        try:
            host = (urlparse(url).netloc or "").lower()
            return host[4:] if host.startswith("www.") else host
        except Exception:
            return ""

    @staticmethod
    def _classify_source_type(domain: str, query: str) -> str:
        d = (domain or "").lower()
        q = (query or "").lower()
        if "wikipedia.org" in d or "britannica.com" in d:
            return "Encyclopedia / Reference"
        if any(x in d for x in ("reuters", "bloomberg", "cnbc", "forbes", "ft.com", "wsj", "techcrunch", "theverge", "autocar")):
            return "News & Analysis"
        if any(x in q for x in ("spec", "model", "price", "lineup", "comparison", "review")):
            return "Product & Review"
        return "Web Publication"

    @classmethod
    def _looks_like_prompt_leak(cls, text: str) -> bool:
        low = " ".join((text or "").split()).lower()
        return any(m in low for m in cls._PROMPT_LEAK_MARKERS)

    @classmethod
    def _is_valid_research_source(
        cls,
        title: str,
        text: str,
        url: str,
        core_terms: List[str],
    ) -> bool:
        """Verify page is clean English prose on the target topic (no CAPTCHA, Cloudflare, or off-topic dumps)."""
        low_title = (title or "").lower()
        low_text = (text or "").lower()
        combined = f"{low_title} {low_text}"

        if not text or len(text.strip()) < 80:
            return False

        # Reject Cloudflare / verification / paywall / gate text
        if any(marker in combined for marker in cls._CHALLENGE_MARKERS):
            return False

        # Reject OCR-corrupted / scrambled character strings (high proportion of bizarre non-standard consonant runs)
        words = re.findall(r"[a-zA-Z]{2,}", text[:1200])
        if words:
            bad_words = sum(1 for w in words if len(w) >= 5 and not re.search(r"[aeiouyAEIOUY]", w))
            if bad_words / len(words) > 0.15:
                return False

        # Topic relevance check: require subject terms to appear prominently
        if core_terms:
            in_title_or_url = any(ct in low_title or ct in (url or "").lower() for ct in core_terms)
            body_hits = sum(low_text.count(ct) for ct in core_terms)
            if not in_title_or_url and body_hits < 2:
                return False
            if body_hits == 0 and not in_title_or_url:
                return False

        return True

    def _scrape_html_requests_sync(self, url: str) -> str:
        """Fast clean HTML prose extraction fallback using requests + BeautifulSoup."""
        if not requests:
            return ""
        try:
            resp = requests.get(
                url,
                timeout=9,
                headers={
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                    )
                },
            )
            if resp.status_code != 200 or "text/html" not in (resp.headers.get("Content-Type", "").lower()):
                return ""
            html_str = resp.text[:400000]

            if BeautifulSoup:
                soup = BeautifulSoup(html_str, "html.parser")
                for tag in soup.select(
                    "script, style, noscript, svg, nav, header, footer, aside, form, button, "
                    "[role='navigation'], [role='banner'], [role='contentinfo'], "
                    "[class*='cookie'], [class*='newsletter'], [class*='subscribe'], "
                    "[class*='sidebar'], [class*='promo'], [class*='footer'], [class*='menu']"
                ):
                    tag.decompose()
                root = (
                    soup.select_one("article")
                    or soup.select_one("main")
                    or soup.select_one("[role='main']")
                    or soup.select_one("#mw-content-text")
                    or soup.body
                    or soup
                )
                paragraphs = []
                seen = set()
                for el in root.select("h2, h3, p, li"):
                    txt = re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
                    min_len = 12 if el.name in ("h2", "h3") else 45
                    if len(txt) >= min_len and txt not in seen:
                        seen.add(txt)
                        paragraphs.append(txt)
                return "\n\n".join(paragraphs)[:6000]

            no_tags = re.sub(r"<(script|style|nav|header|footer|aside)[^>]*>[\s\S]*?</\1>", " ", html_str, flags=re.I)
            plain = re.sub(r"<[^>]+>", "\n", no_tags)
            return plain[:6000]
        except Exception:
            return ""

    async def _execute_search_round(
        self,
        queries: List[str],
        canonical_topic: str = "",
        raw_topic: str = "",
        max_sites: int = 6,
        progress_cb: Optional[Callable] = None,
    ) -> List[Dict[str, Any]]:
        """Collect topic-relevant, non-challenged websites, browse visibly, and extract clean prose."""
        browser = self._get_browser()
        visualize = bool(self.config.get("research", {}).get("visualize_browser", True))
        core_terms = self._core_subject_terms(canonical_topic or (queries[0] if queries else ""), raw_topic)

        results: List[Dict[str, Any]] = []
        seen_urls = set()
        domain_counts: Dict[str, int] = {}

        wiki_seed = getattr(self, "_wiki_seed", None)
        if isinstance(wiki_seed, dict) and wiki_seed.get("url"):
            if self._is_valid_research_source(wiki_seed.get("title", ""), wiki_seed.get("snippet", ""), wiki_seed["url"], core_terms):
                cu = self._canonical_url(wiki_seed["url"])
                dom = wiki_seed.get("domain") or self._extract_domain(cu)
                seen_urls.add(cu)
                domain_counts[dom] = 1
                results.append(wiki_seed)

        # Collect pool of search candidates (extra buffer so skipped Cloudflare/off-topic pages still yield max_sites)
        candidates: List[Dict[str, Any]] = []
        for q in queries:
            search_hits = await asyncio.to_thread(self._get_search_results, q, 6)
            for hit in search_hits:
                url = (hit.get("href") or "").strip()
                if not url or self._is_blocked_research_url(url) or self._is_search_page_url(url):
                    continue
                cu = self._canonical_url(url)
                if cu in seen_urls:
                    continue
                dom = self._extract_domain(cu)
                if not dom or domain_counts.get(dom, 0) >= 2:
                    continue
                title = (hit.get("title") or dom).strip()
                ddg_body = (hit.get("body") or "").strip()
                # Quick pre-filter: title, URL, or DDG snippet should relate to subject
                if core_terms:
                    pre_blob = f"{title} {url} {ddg_body}".lower()
                    if not any(ct in pre_blob for ct in core_terms):
                        continue
                seen_urls.add(cu)
                domain_counts[dom] = domain_counts.get(dom, 0) + 1
                candidates.append({
                    "url": url,
                    "domain": dom,
                    "title": title,
                    "ddg_snippet": ddg_body,
                    "query": q,
                })
                if len(candidates) >= max_sites * 2 + 4:
                    break
            if len(candidates) >= max_sites * 2 + 4:
                break

        if browser and visualize and canonical_topic:
            try:
                search_url = f"https://duckduckgo.com/?q={quote_plus(canonical_topic)}"
                await asyncio.wait_for(browser.execute("browse", {"url": search_url}), timeout=12)
            except Exception:
                pass

        nav_count = 0
        for item in candidates:
            if len(results) >= max_sites:
                break
            url = item["url"]
            dom = item["domain"]
            title = item["title"]
            raw_text = ""

            if browser and visualize and nav_count < 6:
                try:
                    nav_count += 1
                    if nav_count % 2 == 0:
                        try:
                            await browser.execute("recycle_page", {})
                        except Exception:
                            pass
                    await self._emit_progress(progress_cb, f"Reading {dom} ({nav_count}/6)...")
                    browse_res = await asyncio.wait_for(browser.execute("browse", {"url": url}), timeout=15)
                    if browse_res.success:
                        ext_res = await asyncio.wait_for(
                            browser.execute("extract_article", {"clean": True}),
                            timeout=10,
                        )
                        if ext_res.success and ext_res.data:
                            raw_text = (ext_res.data.get("content") or "").strip()
                            page_title = (ext_res.data.get("title") or "").strip()
                            if page_title and len(page_title) > 6:
                                title = page_title
                except Exception as exc:
                    self.logger.debug(f"Browser visit skipped for {url}: {exc}")

            cleaned = self._clean_scraped_text(raw_text) if raw_text else ""
            if len(cleaned) < 250 or any(m in cleaned.lower() for m in self._CHALLENGE_MARKERS):
                http_text = await asyncio.to_thread(self._scrape_html_requests_sync, url)
                http_cleaned = self._clean_scraped_text(http_text)
                if len(http_cleaned) > len(cleaned) and not any(m in http_cleaned.lower() for m in self._CHALLENGE_MARKERS):
                    cleaned = http_cleaned

            ddg_clean = self._clean_scraped_text(item["ddg_snippet"])
            if (len(cleaned) < 120 or any(m in cleaned.lower() for m in self._CHALLENGE_MARKERS)) and len(ddg_clean) >= 80:
                cleaned = ddg_clean

            if not self._is_valid_research_source(title, cleaned, url, core_terms):
                self.logger.info(f"Skipping irrelevant/blocked source: {dom} ({title[:50]})")
                continue

            results.append({
                "title": self._clean_page_title(title),
                "url": url,
                "domain": dom,
                "snippet": cleaned[:2500],
                "query": item["query"],
                "source_type": self._classify_source_type(dom, item["query"]),
            })

            if browser and visualize:
                await asyncio.sleep(0.4)

        return results

    @staticmethod
    def _clean_page_title(title: str) -> str:
        t = re.sub(r"\s+", " ", (title or "Untitled")).strip()
        t = re.sub(r"\s*[\|\-–—]\s*(?:Home|Official Site|Buy Online).*$", "", t, flags=re.I)
        return t[:140] or "Web Source"

    def _get_search_results(self, query: str, max_results: int) -> List[Dict[str, str]]:
        """Return search results via DDGS with crash-safe fallback."""
        use_ddgs = bool(self.config.get("research", {}).get("use_ddgs", True))

        if use_ddgs and DDGS:
            try:
                os.environ.setdefault("PYTHONIOENCODING", "utf-8")
                ddgs = DDGS()
                raw = ddgs.text(query, max_results=max_results)
                results = []
                for item in raw:
                    clean = {}
                    for k, v in item.items():
                        clean[k] = v.encode("utf-8", errors="replace").decode("utf-8") if isinstance(v, str) else v
                    results.append(clean)
                if results:
                    self.logger.info(f"DDGS returned {len(results)} results for '{query}'")
                    return results
            except Exception as exc:
                self.logger.warning(f"DDGS search failed for '{query}': {exc}")

        return self._fallback_search_results(query, max_results)

    def _fallback_search_results(self, query: str, max_results: int) -> List[Dict[str, str]]:
        encoded = quote_plus(query)
        candidates = [
            {
                "title": f"Wikipedia search for {query}",
                "href": f"https://en.wikipedia.org/w/index.php?search={encoded}",
                "body": f"Encyclopedia search results for: {query}",
            },
            {
                "title": f"Google results for {query}",
                "href": f"https://www.google.com/search?q={encoded}",
                "body": f"Search results page for: {query}",
            },
            {
                "title": f"Bing results for {query}",
                "href": f"https://www.bing.com/search?q={encoded}",
                "body": f"Bing results page for: {query}",
            },
        ]
        return candidates[:max_results]

    def _is_blocked_research_url(self, url: str) -> bool:
        try:
            host = (urlparse(url).netloc or "").lower()
        except Exception:
            return False
        return any(domain in host for domain in self._BLOCKED_DOMAINS)

    def _is_search_page_url(self, url: str) -> bool:
        try:
            parsed = urlparse(url)
            host = (parsed.netloc or "").lower()
            path = (parsed.path or "").lower()
            if "google.com" in host and "/search" in path:
                return True
            if "wikipedia.org" in host and "search=" in (parsed.query or ""):
                return True
            if "bing.com" in host and "/search" in path:
                return True
            if "duckduckgo.com" in host and "q=" in (parsed.query or ""):
                return True
        except Exception:
            pass
        return False

    def _clean_scraped_text(self, text: str) -> str:
        """Strip navigation chrome, subscribe banners, cookie gates, and noisy ALL-CAPS menu lines."""
        if not text:
            return ""

        noise_patterns = [
            r"^\s*Accessibility (links|help|feedback)\s*$",
            r"^\s*Skip to (main )?content\s*$",
            r"^\s*(Global Nav|Main [Mm]enu|Sign [Ii]n|Log [Ii]n|Create account)\s*$",
            r"^\s*(Filters and topics|AI Mode|Search Results|AI overview|Thinking)\s*$",
            r"^\s*(Feedback|View all|People also ask|More|Read more|Jump to content|Donate|Help|Tools)\s*$",
            r"^\s*(Got it!?|Accept all|Reject all|Manage cookies)\s*$",
            r"^\s*(SUBSCRIBE|SHOP NEW CARS|SHOP USED CARS|RESEARCH CARS|EXPERT REVIEWS)\s*$",
            r"^\s*New!?Shop For Cars Available Near You\.?\s*$",
            r"^\s*\d+\s+items\s*$",
            r"^\s*(Text|Small|Standard|Large|Wide|Color \(beta\)|Automatic|Light|Dark|Width)\s*$",
            r"^\s*(Related Stories|Advertisement|Sponsored Content|Privacy Policy|Terms of Use)\s*$",
        ]

        inline_noise = [
            "Skip to Content Global Nav Search SUBSCRIBE SHOP NEW CARS",
            "Skip to Content",
            "Global Nav",
            "SHOP USED CARS RESEARCH CARS EXPERT REVIEWS WHAT'S MY CAR WORTH? EXPERT-TESTED GEAR",
            "New!Shop For Cars Available Near You.",
            "This page always uses small font size",
        ]

        nav_tab_pattern = re.compile(
            r"^\s*(All|Images|Videos|Short videos|Shopping|Forums|News|More)"
            r"(\t|\s{2,})(All|Images|Videos|Short videos|Shopping|Forums|News|More)",
            re.IGNORECASE,
        )
        compiled_noise = [re.compile(p, re.IGNORECASE) for p in noise_patterns]

        cleaned = []
        seen_lines = set()
        for line in text.split("\n"):
            stripped = re.sub(r"\s+", " ", line).strip()
            if not stripped:
                continue

            for noise in inline_noise:
                stripped = stripped.replace(noise, "").strip()
            if not stripped:
                continue

            if any(pat.match(stripped) for pat in compiled_noise):
                continue
            if nav_tab_pattern.match(stripped):
                continue

            words = stripped.split()
            if len(words) >= 3 and stripped.isupper() and "." not in stripped:
                continue

            if len(stripped) < 28 and not any(ch in stripped for ch in ".:-%") and not stripped[0].isdigit():
                continue

            key = stripped.lower()
            if key in seen_lines:
                continue
            seen_lines.add(key)
            cleaned.append(stripped)

        result = "\n\n".join(cleaned).strip()
        result = re.sub(r"\n{3,}", "\n\n", result)
        return result

    # ==================== STAGE 3: EXTERNAL AI PLATFORM CONSULTATIONS ====================

    async def _consult_external_ai_agents(
        self,
        ai_prompt: str,
        canonical_topic: str,
        progress_cb: Optional[Callable] = None,
    ) -> List[Dict[str, Any]]:
        """Query accessible web AI platforms visibly via BrowserSkill; verify genuine topic-relevant answers."""
        browser = self._get_browser()
        if not browser:
            return []

        platforms = self.config.get("research", {}).get("ai_platforms") or self.DEFAULT_AI_PLATFORMS
        timeout_per_ai = float(self.config.get("research", {}).get("ai_timeout_seconds", 45))
        core_terms = self._core_subject_terms(canonical_topic)
        outcomes: List[Dict[str, Any]] = []

        for plat in platforms:
            pname = plat.get("name", "AI Assistant")
            purl = plat.get("url", "")
            if not purl:
                continue
            await self._emit_progress(progress_cb, f"Consulting {pname} on '{canonical_topic}' (waiting for response)...")
            try:
                res = await asyncio.wait_for(
                    browser.execute(
                        "consult_ai",
                        {
                            "provider": pname,
                            "url": purl,
                            "query": ai_prompt,
                            "timeout_s": timeout_per_ai,
                        },
                    ),
                    timeout=timeout_per_ai + 20,
                )
                data = res.data if isinstance(res.data, dict) else {}
                raw_ans = (data.get("response") or "").strip()
                clean_ans = self._clean_scraped_text(raw_ans) or raw_ans
                is_on_topic = (
                    bool(clean_ans)
                    and len(clean_ans) >= 80
                    and not self._looks_like_prompt_leak(clean_ans)
                    and (not core_terms or any(ct in clean_ans.lower() for ct in core_terms))
                )
                if res.success and is_on_topic:
                    outcomes.append({
                        "provider": pname,
                        "url": data.get("url", purl),
                        "status": "completed",
                        "response": clean_ans[:3000],
                    })
                else:
                    outcomes.append({
                        "provider": pname,
                        "url": data.get("url", purl),
                        "status": data.get("status", "skipped"),
                        "note": res.error or "No topic-relevant answer returned before timeout/gate.",
                    })
            except Exception as exc:
                outcomes.append({
                    "provider": pname,
                    "url": purl,
                    "status": "skipped",
                    "note": f"Consultation skipped: {exc}",
                })

        return outcomes

    # ==================== STAGE 4: GROUNDED EXECUTIVE SYNTHESIS ====================

    @staticmethod
    def _best_sentences(text: str, max_sentences: int = 3) -> str:
        if not text:
            return ""
        flat = re.sub(r"\s+", " ", text).strip()
        # Split sentences only on terminal punctuation followed by capitalized start (preserving 'S.p.A.', 'U.S.', etc.)
        sents = re.split(r"(?<!\b[A-Za-z]\.)(?<!\.[A-Za-z])(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])", flat)
        picked = [
            s.strip()
            for s in sents
            if len(s.strip()) >= 35
            and not re.match(r"^(skip to|global nav|subscribe|cookie|got it|shop )", s.strip(), re.I)
        ]
        if picked:
            return " ".join(picked[:max_sentences])
        return flat[:350]

    def _synthesize_findings(self, sources: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Deterministic grounded synthesis (guaranteed zero prompt leaks or Cloudflare noise)."""
        if not sources:
            return {
                "title": "Research Report",
                "canonical_topic": "Research Topic",
                "executive_summary": "No relevant verified web sources were returned for this query.",
                "key_takeaways": ["No authoritative sources returned readable data for this query."],
                "comparison_rows": [],
                "technical_analysis": "Insufficient data collected to synthesize technical analysis.",
                "market_and_news": "Insufficient market coverage retrieved.",
                "ai_consensus": "",
                "ai_consultations": [],
                "detailed_findings": [],
                "source_count": 0,
            }

        summary_sentences = []
        takeaways = []
        comparison_rows = []
        for idx, src in enumerate(sources[:6], 1):
            title = src.get("title") or f"Source {idx}"
            domain = src.get("domain") or self._extract_domain(src.get("url", "")) or "web"
            snippet = src.get("snippet", "")
            best = self._best_sentences(snippet, max_sentences=2)
            if idx <= 3 and best:
                summary_sentences.append(best)
            lead_sent = self._best_sentences(snippet, max_sentences=1)
            if lead_sent:
                takeaways.append(f"**{domain}**: {lead_sent[:220]}")
            comparison_rows.append({
                "source": domain,
                "type": src.get("source_type") or "Web Publication",
                "focus": title[:70],
                "key_evidence": (lead_sent or snippet[:180]).replace("|", "/"),
            })

        return {
            "title": "Comprehensive Research Brief",
            "canonical_topic": "Research Topic",
            "executive_summary": " ".join(summary_sentences) or f"Research synthesized from {len(sources)} verified web sources.",
            "key_takeaways": takeaways[:5],
            "comparison_rows": comparison_rows,
            "technical_analysis": "\n\n".join(
                f"**{s.get('title', 'Finding')} ({s.get('domain', '')})**: {self._best_sentences(s.get('snippet', ''), 3)}"
                for s in sources[:3]
                if s.get("snippet")
            ),
            "market_and_news": "\n\n".join(
                f"**{s.get('title', 'Finding')} ({s.get('domain', '')})**: {self._best_sentences(s.get('snippet', ''), 3)}"
                for s in sources[3:6]
                if s.get("snippet")
            ) or "Additional market trends align with core source findings above.",
            "ai_consensus": "",
            "ai_consultations": [],
            "detailed_findings": sources,
            "source_count": len(sources),
        }

    async def _synthesize_findings_async(
        self,
        canonical_topic: str,
        raw_topic: str,
        sources: List[Dict[str, Any]],
        ai_consultations: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """LLM-assisted executive synthesis with strict topic & anti-leakage validation."""
        base = self._synthesize_findings(sources)
        base["canonical_topic"] = canonical_topic
        base["raw_topic"] = raw_topic
        base["title"] = f"{canonical_topic}: Comprehensive Research & Intelligence Brief"
        base["ai_consultations"] = ai_consultations

        successful_ais = [c for c in ai_consultations if c.get("status") == "completed" and c.get("response")]
        core_terms = self._core_subject_terms(canonical_topic, raw_topic)

        if not sources and not successful_ais:
            return base

        dossier_parts = []
        for idx, src in enumerate(sources[:6], 1):
            dom = src.get("domain") or self._extract_domain(src.get("url", ""))
            excerpt = self._best_sentences(src.get("snippet", ""), 3)[:450]
            dossier_parts.append(f"[W{idx} | {dom} | {src.get('title', '')}]\n{excerpt}")

        for aidx, ai in enumerate(successful_ais[:3], 1):
            dossier_parts.append(f"[AI{aidx} | {ai['provider']}]\n{ai['response'][:600]}")

        dossier = "\n\n".join(dossier_parts)[:3600]

        llm_synth = await self._call_llm_json(
            "You are a senior analyst. Write clean factual JSON using ONLY facts from the Dossier. Never copy instructions or placeholders.",
            f"""Subject: {canonical_topic}

Dossier:
{dossier}

Output JSON matching exact keys:
{{"title": "{canonical_topic}: Comprehensive Research Brief", "executive_summary": "...", "key_takeaways": ["...", "..."], "comparison_rows": [{{"subject": "...", "category": "...", "metrics_or_highlights": "..."}}], "technical_analysis": "...", "market_and_news": "...", "ai_consensus": "..."}}""",
        )

        def _valid_text(val: Any, min_len: int = 60, require_topic: bool = False) -> Optional[str]:
            if not isinstance(val, str):
                return None
            s = val.strip()
            if len(s) < min_len or self._looks_like_prompt_leak(s):
                return None
            if require_topic and core_terms and not any(ct in s.lower() for ct in core_terms):
                return None
            return s

        if llm_synth:
            if _valid_text(llm_synth.get("title"), min_len=8, require_topic=True):
                base["title"] = llm_synth["title"].strip()
            es = _valid_text(llm_synth.get("executive_summary"), min_len=80, require_topic=True)
            if es:
                base["executive_summary"] = es
            if isinstance(llm_synth.get("key_takeaways"), list):
                cleaned_bullets = [
                    str(b).strip()
                    for b in llm_synth["key_takeaways"]
                    if isinstance(b, (str, int, float))
                    and len(str(b).strip()) > 15
                    and not self._looks_like_prompt_leak(str(b))
                ]
                if cleaned_bullets:
                    base["key_takeaways"] = cleaned_bullets[:6]
            if isinstance(llm_synth.get("comparison_rows"), list):
                valid_rows = [
                    r for r in llm_synth["comparison_rows"]
                    if isinstance(r, dict)
                    and r.get("subject")
                    and not self._looks_like_prompt_leak(json.dumps(r))
                    and str(r.get("subject")).strip() not in ("...", "Key model/aspect/source")
                ]
                if valid_rows:
                    base["entity_rows"] = valid_rows[:8]
            ta = _valid_text(llm_synth.get("technical_analysis"), min_len=80, require_topic=True)
            if ta:
                base["technical_analysis"] = ta
            mn = _valid_text(llm_synth.get("market_and_news"), min_len=60)
            if mn:
                base["market_and_news"] = mn
            ac = _valid_text(llm_synth.get("ai_consensus"), min_len=40)
            if ac:
                base["ai_consensus"] = ac

        return base

    # ==================== STAGE 5: PROFESSIONAL REPORT GENERATION ====================

    def generate_report(self, research_data: Dict[str, Any], output_path: Optional[str] = None) -> str:
        """Write an executive-grade Markdown research brief to output_path or workspace/reports/."""
        if output_path:
            normalized = str(output_path).replace("\\\\", "/").replace("\\", "/")
            path = normalized
            parent = os.path.dirname(path)
            if parent:
                os.makedirs(parent, exist_ok=True)
        else:
            report_dir = "workspace/reports"
            os.makedirs(report_dir, exist_ok=True)
            path = os.path.join(report_dir, f"research_{int(time.time())}.md")

        title = research_data.get("title") or "Research Report"
        canonical_topic = research_data.get("canonical_topic") or "Research Topic"
        sources = research_data.get("detailed_findings") or []
        ai_consultations = research_data.get("ai_consultations") or []
        completed_ais = [c["provider"] for c in ai_consultations if c.get("status") == "completed"]
        ai_label = ", ".join(completed_ais) if completed_ais else "Local Synthesis Engine"
        unique_domains = len({s.get("domain") or self._extract_domain(s.get("url", "")) for s in sources if s.get("url")})

        lines: List[str] = []
        lines.append(f"# {title}")
        lines.append("")
        lines.append("| Metadata | Value |")
        lines.append("| :--- | :--- |")
        lines.append(f"| **Subject** | {canonical_topic} |")
        lines.append(f"| **Generated On** | {time.strftime('%Y-%m-%d %H:%M:%S')} |")
        lines.append(f"| **Web Sources Analyzed** | {len(sources)} verified articles across {unique_domains} domain(s) |")
        lines.append(f"| **AI Platforms Consulted** | {ai_label} |")
        lines.append("")

        lines.append("## 1. Executive Summary")
        lines.append("")
        lines.append(research_data.get("executive_summary", "No summary available."))
        lines.append("")

        takeaways = research_data.get("key_takeaways") or []
        if takeaways:
            lines.append("> **Key Takeaways**")
            lines.append(">")
            for bullet in takeaways:
                lines.append(f"> - {str(bullet).replace(chr(10), ' ')}")
            lines.append("")

        entity_rows = research_data.get("entity_rows") or []
        comparison_rows = research_data.get("comparison_rows") or []
        if entity_rows or comparison_rows:
            lines.append("## 2. Comparative Overview & Key Metrics")
            lines.append("")
            if entity_rows:
                lines.append("| Subject / Model | Category | Key Specifications & Highlights |")
                lines.append("| :--- | :--- | :--- |")
                for row in entity_rows:
                    subj = str(row.get("subject", "")).replace("|", "/").strip()
                    cat = str(row.get("category", "")).replace("|", "/").strip()
                    hl = str(row.get("metrics_or_highlights", "")).replace("|", "/").strip()
                    lines.append(f"| **{subj}** | {cat} | {hl} |")
                lines.append("")
            if comparison_rows:
                lines.append("| Domain | Source Type | Focus | Primary Evidence |")
                lines.append("| :--- | :--- | :--- | :--- |")
                for row in comparison_rows:
                    dom = str(row.get("source", "")).replace("|", "/").strip()
                    stype = str(row.get("type", "")).replace("|", "/").strip()
                    focus = str(row.get("focus", "")).replace("|", "/").strip()
                    ev = str(row.get("key_evidence", "")).replace("|", "/").strip()
                    lines.append(f"| `{dom}` | {stype} | {focus} | {ev} |")
                lines.append("")

        tech = research_data.get("technical_analysis")
        if tech:
            lines.append("## 3. Technical & Product Deep Dive")
            lines.append("")
            lines.append(tech)
            lines.append("")

        market = research_data.get("market_and_news")
        if market:
            lines.append("## 4. Market Landscape & Recent Developments")
            lines.append("")
            lines.append(market)
            lines.append("")

        if ai_consultations or research_data.get("ai_consensus"):
            lines.append("## 5. External AI Agent Consultations")
            lines.append("")
            if research_data.get("ai_consensus"):
                lines.append(research_data["ai_consensus"])
                lines.append("")
            for item in ai_consultations:
                pname = item.get("provider", "AI Platform")
                status = item.get("status", "skipped")
                purl = item.get("url", "")
                if status == "completed" and item.get("response"):
                    lines.append(f"### {pname} ([session]({purl}))")
                    lines.append("")
                    lines.append(item["response"])
                    lines.append("")
                else:
                    note = item.get("note", "Requires user sign-in or human verification in browser.")
                    lines.append(f"- **{pname}** ({purl}): *Not retrieved — {note}*")
            lines.append("")

        lines.append("## 6. Verified Sources & Citations")
        lines.append("")
        if sources:
            for idx, item in enumerate(sources, 1):
                stitle = item.get("title", "Untitled")
                surl = item.get("url", "")
                sdom = item.get("domain") or self._extract_domain(surl)
                summary_excerpt = self._best_sentences(item.get("snippet", ""), max_sentences=3)
                lines.append(f"### {idx}. [{stitle}]({surl})")
                lines.append(f"*Domain: `{sdom}` | Category: {item.get('source_type', 'Web Publication')}*")
                lines.append("")
                lines.append(summary_excerpt or "Content referenced above.")
                lines.append("")
        else:
            lines.append("No external web citations were captured during this run.")
            lines.append("")

        lines.append("---")
        lines.append(f"*Compiled autonomously by Indra Deep Research Engine v2 • {time.strftime('%Y-%m-%d %H:%M:%S')}*")

        content = "\n".join(lines)
        try:
            with open(path, "w", encoding="utf-8") as f:
                f.write(content)
            return path
        except Exception as e:
            self.logger.error(f"Failed to write report: {e}")
            return ""
