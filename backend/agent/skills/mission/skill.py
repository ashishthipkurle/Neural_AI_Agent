"""
Mission Control Skill - Autonomous objective execution with remote reporting.
Wrapper around PlanningSkill that adds resilience and Telegram updates.
"""

import logging
import time
import re
from typing import Dict, Any, Optional, List

from ..base_skill import BaseSkill, SkillResult, SkillManifest, SkillHealth

def _markdown_to_html_fallback(md_text: str) -> str:
    """Lightweight Markdown-to-HTML converter used if python-markdown is unavailable."""
    import html as _html
    lines = (md_text or "").splitlines()
    out: List[str] = []
    in_list = False
    in_table = False
    table_header_done = False

    def _inline(txt: str) -> str:
        escaped = _html.escape(txt)
        escaped = re.sub(
            r'\[([^\]]+)\]\((https?://[^)\s]+)\)',
            lambda m: f'<a href="{m.group(2)}">{m.group(1)}</a>',
            escaped,
        )
        escaped = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', escaped)
        escaped = re.sub(r'\*(.+?)\*', r'<em>\1</em>', escaped)
        escaped = re.sub(r'`([^`]+)`', r'<code>\1</code>', escaped)
        return escaped

    def _close_blocks() -> None:
        nonlocal in_list, in_table, table_header_done
        if in_list:
            out.append("</ul>")
            in_list = False
        if in_table:
            out.append("</tbody></table>")
            in_table = False
            table_header_done = False

    for raw in lines:
        s = raw.strip()
        if not s:
            _close_blocks()
            continue
        if s.startswith("|") and s.endswith("|"):
            if in_list:
                out.append("</ul>")
                in_list = False
            cells = [c.strip() for c in s.strip("|").split("|")]
            if all(re.match(r"^:?-{2,}:?$", c) for c in cells):
                continue
            if not in_table:
                out.append("<table><thead><tr>")
                for c in cells:
                    out.append(f"<th>{_inline(c)}</th>")
                out.append("</tr></thead><tbody>")
                in_table = True
                table_header_done = True
            elif table_header_done:
                out.append("<tr>")
                for c in cells:
                    out.append(f"<td>{_inline(c)}</td>")
                out.append("</tr>")
            continue

        if in_table:
            out.append("</tbody></table>")
            in_table = False
            table_header_done = False

        if s == "---":
            _close_blocks()
            out.append("<hr/>")
        elif s.startswith("### "):
            _close_blocks()
            out.append(f"<h3>{_inline(s[4:])}</h3>")
        elif s.startswith("## "):
            _close_blocks()
            out.append(f"<h2>{_inline(s[3:])}</h2>")
        elif s.startswith("# "):
            _close_blocks()
            out.append(f"<h1>{_inline(s[2:])}</h1>")
        elif s.startswith("> "):
            _close_blocks()
            out.append(f"<blockquote><p>{_inline(s[2:])}</p></blockquote>")
        elif s.startswith("- ") or s.startswith("* "):
            if not in_list:
                out.append("<ul>")
                in_list = True
            out.append(f"<li>{_inline(s[2:])}</li>")
        else:
            _close_blocks()
            out.append(f"<p>{_inline(s)}</p>")
    _close_blocks()
    return "\n".join(out)


def _write_minimal_pdf_bytes(text: str, out_path: str) -> str:
    """Pure-Python valid multi-page %PDF-1.4 writer used if headless browser rendering fails."""
    import textwrap

    wrapped_lines: List[str] = []
    for raw_line in (text or "").splitlines():
        clean_line = raw_line.encode("latin-1", errors="replace").decode("latin-1")
        if not clean_line.strip():
            wrapped_lines.append("")
            continue
        wrapped_lines.extend(textwrap.wrap(clean_line, width=88) or [""])
    if not wrapped_lines:
        wrapped_lines = ["Report"]

    lines_per_page = 48
    pages_lines = [
        wrapped_lines[i:i + lines_per_page]
        for i in range(0, len(wrapped_lines), lines_per_page)
    ]

    def _pdf_escape(val: str) -> str:
        return val.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    # Build PDF objects cleanly: 1 Catalog, 2 Pages, 3 Font, then per page (Page obj + Content obj)
    objects: List[bytes] = []
    objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")

    page_ids: List[int] = []
    next_id = 4
    page_objs: List[bytes] = []
    for page_chunk in pages_lines:
        page_id = next_id
        content_id = next_id + 1
        next_id += 2
        page_ids.append(page_id)

        stream_cmds = ["BT", "/F1 10 Tf", "50 760 Td", "14 TL"]
        for idx_line, ln in enumerate(page_chunk):
            escaped = _pdf_escape(ln)
            if idx_line == 0:
                stream_cmds.append(f"({escaped}) Tj")
            else:
                stream_cmds.append(f"T* ({escaped}) Tj")
        stream_cmds.append("ET")
        stream_bytes = "\n".join(stream_cmds).encode("latin-1", errors="replace")

        page_objs.append(
            f"{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n".encode("ascii")
        )
        page_objs.append(
            f"{content_id} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        )

    kids_str = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects.append(f"2 0 obj\n<< /Type /Pages /Kids [{kids_str}] /Count {len(page_ids)} >>\nendobj\n".encode("ascii"))
    objects.append(b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
    objects.extend(page_objs)

    pdf_chunks = [b"%PDF-1.4\n"]
    offsets = [0]
    for obj in objects:
        offsets.append(sum(len(c) for c in pdf_chunks))
        pdf_chunks.append(obj)

    xref_pos = sum(len(c) for c in pdf_chunks)
    total_objs = len(objects) + 1
    xref_lines = [f"xref\n0 {total_objs}\n", "0000000000 65535 f \n"]
    for off in offsets[1:]:
        xref_lines.append(f"{off:010d} 00000 n \n")
    pdf_chunks.append("".join(xref_lines).encode("ascii"))
    pdf_chunks.append(
        f"trailer\n<< /Size {total_objs} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    with open(out_path, "wb") as f:
        f.write(b"".join(pdf_chunks))
    return out_path


async def render_markdown_to_pdf(
    md_path: str,
    pdf_path: Optional[str] = None,
    title: str = "Report",
    cancel_check: Optional[Any] = None,
) -> Optional[str]:
    """Render a Markdown file to PDF using Playwright Chromium, with pure-Python PDF fallback."""
    import os
    logger = logging.getLogger("PDFRenderer")
    if cancel_check is not None and cancel_check():
        return None
    if not md_path or not os.path.exists(md_path):
        logger.warning(f"MD file not found for PDF render: {md_path}")
        return None

    with open(md_path, "r", encoding="utf-8", errors="replace") as f:
        md_text = f.read()

    out_pdf = pdf_path or (md_path.rsplit(".", 1)[0] + ".pdf")
    parent = os.path.dirname(out_pdf)
    if parent:
        os.makedirs(parent, exist_ok=True)

    try:
        try:
            import markdown
            html_body = markdown.markdown(
                md_text,
                extensions=["tables", "fenced_code", "codehilite", "toc"],
            )
        except Exception:
            html_body = _markdown_to_html_fallback(md_text)

        import html as _html_mod
        safe_title = _html_mod.escape(title or "Research Report")
        full_html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{safe_title}</title>
<style>
@page {{ size: A4; margin: 22mm 16mm 20mm 16mm; }}
* {{ box-sizing: border-box; }}
body {{
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    margin: 0;
    color: #1e293b;
    font-size: 10.5pt;
    line-height: 1.62;
    background: #ffffff;
}}
h1 {{
    background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%);
    color: #ffffff;
    font-size: 19pt;
    font-weight: 700;
    letter-spacing: -0.015em;
    padding: 20px 24px;
    margin: 0 0 18px 0;
    border-radius: 10px;
    border: none;
    line-height: 1.25;
    box-shadow: 0 4px 14px rgba(15, 23, 42, 0.14);
}}
h2 {{
    color: #0f172a;
    font-size: 13pt;
    font-weight: 700;
    margin: 24px 0 10px 0;
    padding-bottom: 5px;
    border-bottom: 2px solid #2563eb;
    break-after: avoid;
    page-break-after: avoid;
}}
h3 {{
    color: #1e40af;
    font-size: 11pt;
    font-weight: 600;
    margin: 14px 0 6px 0;
    break-after: avoid;
    page-break-after: avoid;
}}
p {{
    margin: 0 0 10px 0;
    text-align: left;
    overflow-wrap: anywhere;
}}
ul, ol {{
    margin: 6px 0 12px 0;
    padding-left: 20px;
}}
li {{
    margin-bottom: 5px;
}}
a {{
    color: #1d4ed8;
    text-decoration: none;
    font-weight: 500;
    overflow-wrap: anywhere;
}}
hr {{
    border: none;
    border-top: 1px solid #cbd5e1;
    margin: 18px 0;
}}
table {{
    border-collapse: collapse;
    width: 100%;
    table-layout: auto;
    margin: 12px 0 18px 0;
    font-size: 9.5pt;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    overflow: hidden;
}}
thead {{ display: table-header-group; }}
tr {{ break-inside: avoid; page-break-inside: avoid; }}
th {{
    background: #1e293b;
    color: #f8fafc;
    font-weight: 600;
    text-align: left;
    padding: 8px 10px;
    border-bottom: 2px solid #2563eb;
    white-space: nowrap;
}}
td {{
    padding: 7px 10px;
    border-bottom: 1px solid #e2e8f0;
    vertical-align: top;
    overflow-wrap: break-word;
    word-break: normal;
}}
td:first-child {{
    min-width: 112px;
    white-space: nowrap;
}}
tbody tr:nth-child(even) {{ background: #f8fafc; }}
blockquote {{
    border-left: 4px solid #2563eb;
    background: #eff6ff;
    color: #1e293b;
    margin: 14px 0;
    padding: 12px 16px;
    border-radius: 0 8px 8px 0;
    break-inside: avoid;
    page-break-inside: avoid;
}}
blockquote p:last-child {{ margin-bottom: 0; }}
pre {{
    background: #f1f5f9;
    border: 1px solid #e2e8f0;
    padding: 10px 12px;
    border-radius: 6px;
    overflow-x: auto;
    font-size: 9pt;
    break-inside: avoid;
}}
code {{
    background: #f1f5f9;
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 9.2pt;
    color: #0f172a;
}}
</style></head><body>{html_body}</body></html>"""

        header_tpl = (
            "<div style=\"font-family:Segoe UI,Arial,sans-serif;font-size:8px;color:#64748b;"
            "width:100%;padding:0 16mm;display:flex;justify-content:space-between;\">"
            f"<span>INDRA INTELLIGENCE BRIEF</span><span>{safe_title[:65]}</span></div>"
        )
        footer_tpl = (
            "<div style=\"font-family:Segoe UI,Arial,sans-serif;font-size:8px;color:#64748b;"
            "width:100%;padding:0 16mm;display:flex;justify-content:space-between;\">"
            "<span>Generated by Indra Deep Research Engine</span>"
            "<span>Page <span class='pageNumber'></span> of <span class='totalPages'></span></span></div>"
        )

        from playwright.async_api import async_playwright
        if cancel_check is not None and cancel_check():
            return None
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True)
            try:
                if cancel_check is not None and cancel_check():
                    return None
                page = await browser.new_page()
                await page.set_content(full_html, wait_until="load")
                if cancel_check is not None and cancel_check():
                    return None
                await page.pdf(
                    path=out_pdf,
                    format="A4",
                    margin={"top": "22mm", "bottom": "20mm", "left": "16mm", "right": "16mm"},
                    print_background=True,
                    display_header_footer=True,
                    header_template=header_tpl,
                    footer_template=footer_tpl,
                )
            finally:
                await browser.close()

        logger.info(f"Report rendered to PDF: {out_pdf}")
        return out_pdf
    except Exception as exc:
        logger.warning(f"Playwright PDF render unavailable ({exc}); using pure-Python PDF fallback.")
        try:
            _write_minimal_pdf_bytes(md_text, out_pdf)
            return out_pdf
        except Exception as fallback_exc:
            logger.error(f"PDF fallback render failed: {fallback_exc}")
            return None


class MissionControlSkill(BaseSkill):
    """
    Manages long-running "Missions".
    
    Actions:
    - start_mission: Begin an autonomous mission.
    """

    def __init__(self, agent=None):
        super().__init__()
        self._skill_router = None # Injected
        self._telegram_skill = None # Injected or resolved via router
        self._agent = agent
        self._runtime_reporter = None
        self._cancelled = False

    def cancel(self) -> None:
        self._cancelled = True

    def reset_cancel(self) -> None:
        self._cancelled = False

    def _is_cancelled(self) -> bool:
        if self._cancelled:
            return True
        if self._agent is not None and hasattr(self._agent, "is_cancelled"):
            try:
                return bool(self._agent.is_cancelled())
            except Exception:
                return False
        return False

    async def _sleep_cancelable(self, seconds: float) -> bool:
        import asyncio as _aio
        remaining = max(0.0, float(seconds))
        while remaining > 0:
            if self._is_cancelled():
                return False
            chunk = min(0.1, remaining)
            await _aio.sleep(chunk)
            remaining -= chunk
        return not self._is_cancelled()

    @property
    def name(self) -> str:
        return "mission"

    @property
    def manifest(self) -> SkillManifest:
        return SkillManifest(
            name="mission",
            version="1.0.0",
            description="Autonomous mission controller. Handles complex, long-running tasks, sustained web interactions, and multi-step workflows with remote reporting.",
            actions=["start_mission"],
            requires=[],
            permissions=["skills", "network"]
        )

    def set_skill_router(self, router):
        self._skill_router = router
        self.logger.info(f"MissionSkill received router: {type(router).__name__}")

    def set_runtime_reporter(self, reporter):
        """Inject runtime reporter callback for live UI/WebSocket updates."""
        self._runtime_reporter = reporter

    def can_handle(self, intent: str, context: Optional[Dict] = None) -> float:
        intent_lower = intent.lower()
        if any(x in intent_lower for x in ["start mission", "mission mode", "autonomously", "build all night"]):
            return 0.9
        return 0.0

    async def execute(self, action: str, params: Dict[str, Any], context: Optional[Dict[str, Any]] = None) -> SkillResult:
        # Handle raw intent strings (from SkillRouter)
        action_lower = action.lower()
        if "start mission" in action_lower or "mission mode" in action_lower:
            # Extract goal from raw intent
            goal = action_lower.replace("start mission:", "").replace("start mission", "").replace("mission mode:", "").replace("mission mode", "").strip()
            if goal:
                params = {"goal": goal}
            action = "start_mission"
        
        if action == "start_mission":
            return await self._start_mission(params)
        return SkillResult(success=False, error=f"Unknown action: {action}")

    async def _start_mission(self, params: Dict) -> SkillResult:
        goal = params.get("goal")
        if not goal:
            return SkillResult(success=False, error="Mission requires a goal.")

        def _emit_done() -> None:
            """Best-effort signal to clear UI processing indicators."""
            reporter = self._runtime_reporter
            if reporter is None and self._agent is not None:
                reporter = getattr(self._agent, "sync_broadcast", None)
            if not reporter:
                return
            try:
                reporter("status", "system", "Done")
            except TypeError:
                # Back-compat with any reporter that doesn't accept status events.
                try:
                    reporter("action", "system", "[Mission] Done")
                except Exception:
                    return
            except Exception:
                return

        constraints = self._extract_goal_constraints(goal)
        self.reset_cancel()

        await self._report(f"Mission: {goal}")

        # 1. Decompose Goal (using PlanningSkill)
        if self._is_cancelled():
            _emit_done()
            return SkillResult(success=False, error="Mission stopped by user.")
        plan_result = await self._call_skill("planning", "plan", {"goal": goal})
        if self._is_cancelled():
            _emit_done()
            return SkillResult(success=False, error="Mission stopped by user.")
        if not plan_result.success:
            await self._report(f"Planning failed: {plan_result.error}")
            _emit_done()
            return SkillResult(success=False, error=plan_result.error)

        plan = plan_result.data.get("plan") if plan_result.data else {}
        steps = plan.get("steps", []) if plan else []
        steps = self._apply_constraints_to_steps(steps, constraints)
        
        await self._report(f"Plan: {len(steps)} steps.", silent=True)

        # 2. Execute Steps Loop (cancellable via Stop)
        previous_result = None
        MAX_RETRIES = 5
        MAX_REROUTES = 2
        reroute_count = 0
        
        step_index = 0
        while step_index < len(steps):
            if self._is_cancelled():
                _emit_done()
                return SkillResult(success=False, error="Mission stopped by user.")
            step = steps[step_index]
            step_id = step.get("id", step_index + 1)
            desc = step.get("description", "")
            skill = step.get("skill", "")
            action = step.get("action", "")
            step_params = step.get("params", {})
            
            await self._report(f"Step {step_id}: {desc}", silent=True)
            
            # ---- PRE-STEP: Before screenshot, restore dev server in browser ----
            if skill == "vision" and action == "screenshot":
                dev_url = getattr(self, "_mission_dev_url", None)
                if dev_url:
                    self.logger.info(f"Restoring dev server {dev_url} in browser before screenshot...")
                    try:
                        nav_r = await self._call_skill("browser", "navigate", {"url": dev_url})
                        if nav_r.success:
                            import asyncio as _aio2
                            await _aio2.sleep(3)  # let page render
                            self.logger.info("Browser showing dev site for screenshot.")
                    except Exception as _e:
                        self.logger.warning(f"Could not restore dev URL before screenshot: {_e}")

            # Pass previous result to next step via context
            step_context = {"previous_result": previous_result}
            
            # Execute with AUTO-RETRY
            step_result = None
            last_error = None
            is_browser_chat_loop = (skill == "browser" and action == "browser_chat_loop")
            step_max_retries = 1 if is_browser_chat_loop else MAX_RETRIES
            
            for attempt in range(1, step_max_retries + 1):
                if self._is_cancelled():
                    _emit_done()
                    return SkillResult(success=False, error="Mission stopped by user.")
                if attempt == 1 and skill == "coding" and action == "scaffold_react_website":
                    await self._report("coding skill scaffold in progress", silent=True)
                step_result = await self._call_skill(skill, action, step_params, step_context)
                if self._is_cancelled():
                    _emit_done()
                    return SkillResult(success=False, error="Mission stopped by user.")
                
                if step_result.success:
                    break
                else:
                    last_error = step_result.error
                    if attempt < step_max_retries:
                        self.logger.warning(f"Step {step_id} failed (attempt {attempt}): {last_error}. Retrying...")
                        if not await self._sleep_cancelable(1 + attempt):
                            _emit_done()
                            return SkillResult(success=False, error="Mission stopped by user.")
            
            if step_result and step_result.success:
                previous_result = step_result.data

                # ---- AUTO-OPEN: after coding builds a site, navigate browser to it ----
                if skill == "coding" and action == "scaffold_react_website":
                    await self._report("coding skill scaffold started", silent=True)
                    project_path = (previous_result or {}).get("project_path") if isinstance(previous_result, dict) else None
                    if project_path:
                        await self._report(f"coding skill project_path: '{project_path}'", silent=True)
                    local_url = (previous_result or {}).get("local_url") if isinstance(previous_result, dict) else None
                    if local_url:
                        self.logger.info(f"Dev server running at {local_url}. Opening in browser...")
                        await self._report(f"Opening {local_url} in browser...", silent=True)
                        try:
                            nav_result = await self._call_skill("browser", "navigate", {"url": local_url})
                            if nav_result.success:
                                import asyncio as _aio
                                await _aio.sleep(4)  # let page render fully
                                self.logger.info("Browser loaded the running site.")
                            else:
                                self.logger.warning(f"Browser navigate failed: {nav_result.error}")
                        except Exception as nav_exc:
                            self.logger.warning(f"Could not open site in browser: {nav_exc}")
                    # Store URL in context for later steps (e.g. screenshot)
                    if not hasattr(self, "_mission_dev_url"):
                        self._mission_dev_url = local_url

                await self._report(f"Step {step_id} done.", silent=True)
                step_index += 1
            else:
                if is_browser_chat_loop:
                    # Do not reroute/retry this long-running step endlessly.
                    await self._report(f"Step {step_id} completed with interruptions: {last_error}")
                    previous_result = step_result.data if step_result and step_result.data else {"error": last_error}
                    step_index += 1
                    continue

                # NEVER-STOP-UNTIL-DONE: Attempt reroute (unless stopped by user)
                if self._is_cancelled():
                    _emit_done()
                    return SkillResult(success=False, error="Mission stopped by user.")
                if reroute_count < MAX_REROUTES:
                    reroute_count += 1
                    self.logger.warning(f"Step {step_id} failed. Attempting reroute {reroute_count}/{MAX_REROUTES}...")
                    
                    # Report reroute (NOT silent, as it's a deviation)
                    await self._report(f"Step {step_id} failed. Rerouting...")
                    
                    # Re-plan using the ORIGINAL goal (not a corrupted version)
                    # This ensures search queries stay clean
                    replan_result = await self._call_skill("planning", "plan", {"goal": goal})
                    
                    if replan_result.success and replan_result.data:
                        new_plan = replan_result.data.get("plan", {})
                        new_steps = new_plan.get("steps", [])
                        if new_steps:
                            steps = new_steps
                            step_index = 0
                            await self._report(f"New plan: {len(steps)} steps.", silent=True)
                            continue
                    
                    # If re-plan also failed, move to next step anyway
                    self.logger.error(f"Reroute failed, skipping step {step_id}")
                    step_index += 1
                else:
                    await self._report(f"Step {step_id} failed after {MAX_RETRIES} attempts and {MAX_REROUTES} reroutes: {last_error}")

                    # If failed step produced a partial report/transcript, try to send it.
                    try:
                        if step_result and isinstance(step_result.data, dict):
                            partial_report_path = step_result.data.get("report_path")
                            partial_content = step_result.data.get("content")

                            if partial_report_path:
                                await self._report("Mission failed, but sending partial report...")
                                await self._call_skill("telegram", "send_document", {
                                    "path": partial_report_path,
                                    "caption": f"Partial Mission Report: {goal}"
                                })
                            elif partial_content:
                                snippet = str(partial_content)
                                if len(snippet) > 3500:
                                    snippet = snippet[:3500] + "..."
                                await self._report(f"Mission failed, partial output:\n\n{snippet}")
                    except Exception as report_err:
                        self.logger.warning(f"Failed to send partial mission report: {report_err}")

                    _emit_done()
                    return SkillResult(success=False, error=f"Mission failed at step {step_id}")

        # Report final result if available
        final_msg = f"Mission Complete: {goal}"
        if previous_result:
            # Case 1: Result has a report file (e.g. Deep Research, Browser Chat)
            if isinstance(previous_result, dict) and "report_path" in previous_result:
                report_path = previous_result["report_path"]
                summary = previous_result.get("summary", previous_result.get("content", "Research completed."))
                if isinstance(summary, str) and len(summary) > 300:
                    summary = summary[:300] + "..."
                
                # Send summary first
                await self._report(f"{final_msg}\n\nSummary: {summary}\n\nSending full report...")
                
                # Try to convert to PDF before sending
                pdf_path = await self._render_md_to_pdf(report_path)
                send_path = pdf_path if pdf_path else report_path
                
                # Send the file
                try:
                    await self._call_skill("telegram", "send_document", {
                        "path": send_path,
                        "caption": f"Mission Report: {goal}"
                    })
                    _emit_done()
                    return SkillResult(success=True, message="Mission Complete (Report sent)")
                except Exception as e:
                    self.logger.error(f"Failed to send report file: {e}")
                    final_msg += f"\n\n(Failed to send report file: {e}. Path: {send_path})"

            # Case 2: Result has direct content
            elif isinstance(previous_result, dict) and "content" in previous_result:
                # This is a formatted research report
                content = previous_result["content"]
                # Telegram has 4096 char limit per message.
                # If content is large, save to file and send document.
                if len(content) > 3000: # Threshold for file
                    try:
                        # Save to file
                        from pathlib import Path
                        import time
                        
                        mission_dir = Path("agent/data/missions")
                        mission_dir.mkdir(parents=True, exist_ok=True)
                        
                        timestamp = int(time.time())
                        md_filename = f"mission_report_{timestamp}.md"
                        md_path = mission_dir / md_filename
                        
                        # Add header
                        file_content = f"# Mission Report: {goal}\n\n"
                        file_content += f"Generated: {time.strftime('%Y-%m-%d %H:%M:%S')}\n\n"
                        file_content += content
                        
                        with open(md_path, "w", encoding="utf-8") as f:
                            f.write(file_content)
                        
                        # Try to convert to PDF
                        pdf_path = await self._render_md_to_pdf(str(md_path))
                        send_path = pdf_path if pdf_path else str(md_path)
                            
                        # Send document
                        await self._report(f"Mission complete. Sending report...")
                        await self._call_skill("telegram", "send_document", {
                            "path": send_path,
                            "caption": f"Mission Report: {goal}"
                        })
                        _emit_done()
                        return SkillResult(success=True, message="Mission Complete (Sent as file)")
                        
                    except Exception as e:
                        self.logger.error(f"Failed to send file: {e}")
                        # Fallback to chunking
                        await self._report(final_msg)
                        for i in range(0, len(content), 4000):
                            chunk = content[i:i+4000]
                            await self._report(chunk)
                else:
                    final_msg += f"\n\n{content}"
            else:
                # Fallback for other result types
                result_str = str(previous_result)
                if len(result_str) > 3500:
                    result_str = result_str[:3500] + "... (more)"
                final_msg += f"\n\nResult: {result_str}"
        
        await self._report(final_msg)
        _emit_done()
        return SkillResult(success=True, message="Mission Complete")

    async def _call_skill(self, skill_name: str, action: str, params: Dict, context: Dict = None) -> SkillResult:
        """Helper to call other skills via router."""
        if not self._skill_router:
            return SkillResult(success=False, error="Router not linked")
        
        try:
             if hasattr(self._skill_router, 'execute_skill_action'):
                 # Execute and await if needed
                 import inspect
                 result = self._skill_router.execute_skill_action(skill_name, action, params, context)
                 
                 if inspect.isawaitable(result):
                     result = await result
                 
                 # SkillRouter returns ExecutionResult, unwrap to get SkillResult
                 if hasattr(result, 'result') and result.result is not None:
                     return result.result  # This is the actual SkillResult
                 elif hasattr(result, 'success'):
                     # It's already a SkillResult or similar
                     return SkillResult(success=result.success, error=getattr(result, 'error', None))
                 return result
             return SkillResult(success=False, error=f"Router cannot execute {skill_name}.{action}")
        except Exception as e:
             return SkillResult(success=False, error=f"Call failed: {e}")

    async def _render_md_to_pdf(self, md_path: str) -> Optional[str]:
        """Convert a Markdown report file to PDF via shared renderer, or None on failure."""
        return await render_markdown_to_pdf(md_path, title="Mission Report")

    async def _report(self, message: str, silent: bool = False) -> None:
        """Send update to live UI + Telegram (Telegram can be silenced)."""
        self.logger.info(f"MISSION REPORT: {message}")

        # Always send to live UI stream when available.
        self._emit_runtime_update(message)

        if silent:
            return

        # Try to send to Telegram
        try:
            await self._call_skill("telegram", "send_message", {"message": message})
        except Exception as e:
            self.logger.warning(f"Failed to report to Telegram: {e}")

    def _emit_runtime_update(self, message: str) -> None:
        """Emit mission progress to websocket listeners via runtime reporter."""
        reporter = self._runtime_reporter
        if reporter is None and self._agent is not None:
            reporter = getattr(self._agent, "sync_broadcast", None)

        if not reporter:
            return

        try:
            reporter("action", "system", f"[Mission] {message}")
        except Exception as exc:
            self.logger.debug(f"Runtime report skipped: {exc}")

    def health(self) -> SkillHealth:
        return SkillHealth.READY

    def _extract_goal_constraints(self, goal: str) -> Dict[str, Any]:
        """Extract explicit execution constraints from user goal text."""
        goal_lower = goal.lower()
        constraints: Dict[str, Any] = {}

        duration_match = re.search(
            r"(?:for\s+)?(?:approximately\s+)?(\d+)\s*(minute|minutes|min|mins|m|hour|hours|hr|hrs|h)\b",
            goal_lower,
            re.IGNORECASE,
        )
        if duration_match:
            amount = int(duration_match.group(1))
            unit = duration_match.group(2).lower()
            if unit in ["hour", "hours", "hr", "hrs", "h"]:
                constraints["duration_minutes"] = max(1, amount * 60)
            else:
                constraints["duration_minutes"] = max(1, amount)

        if "telegram" in goal_lower:
            constraints["report_channel"] = "telegram"

        return constraints

    def _apply_constraints_to_steps(self, steps: List[Dict[str, Any]], constraints: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Apply extracted constraints onto generated plan steps before execution."""
        if not steps:
            return steps

        duration_minutes = constraints.get("duration_minutes")
        if duration_minutes is None:
            return steps

        for step in steps:
            if step.get("skill") == "browser" and step.get("action") == "browser_chat_loop":
                params = step.get("params") or {}
                params["duration"] = f"{duration_minutes}m"
                step["params"] = params
                step["description"] = f"Engage in conversation loop (Read -> Reply) for {duration_minutes} mins"

        return steps
