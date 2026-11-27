import asyncio
import base64
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import CallbackQueryHandler, CommandHandler, ContextTypes, MessageHandler, filters

logger = logging.getLogger(__name__)

AGENT_OPTIONS = [
    ("general", "🧠 Indra (Home)"),
    ("computer_control", "⚡ Vayu (PC Control)"),
    ("coding", "💻 Shilpi (Coding)"),
    ("trading", "📈 Kubera (Trading)"),
    ("hacking", "🛡️ Vajra (Security)"),
    ("workflow", "🔄 Setu (Workflows)"),
    ("content_creator", "✍️ Vani (Content)"),
]


def build_control_keyboard(active_agent_id: str = "general") -> InlineKeyboardMarkup:
    """Build mobile-friendly inline dashboard for switching agents & running quick PC actions."""
    rows: List[List[InlineKeyboardButton]] = []
    pair: List[InlineKeyboardButton] = []
    for aid, label in AGENT_OPTIONS:
        prefix = "✅ " if aid == active_agent_id else ""
        pair.append(InlineKeyboardButton(f"{prefix}{label}", callback_data=f"agent:{aid}"))
        if len(pair) == 2:
            rows.append(pair)
            pair = []
    if pair:
        rows.append(pair)

    rows.append([
        InlineKeyboardButton("📸 Screenshot", callback_data="action:screenshot"),
        InlineKeyboardButton("📊 Status", callback_data="action:status"),
        InlineKeyboardButton("⏹️ Stop", callback_data="action:stop"),
    ])
    rows.append([
        InlineKeyboardButton("🔄 Workflows", callback_data="action:workflows"),
        InlineKeyboardButton("📁 Reports", callback_data="action:reports"),
    ])
    return InlineKeyboardMarkup(rows)


async def _send_chunked(bot_or_msg, chat_id: int, text: str, reply_to_message=None) -> None:
    """Safely send messages exceeding Telegram's 4096-character limit in clean chunks."""
    body = (text or "").strip() or "Done."
    for idx in range(0, len(body), 3800):
        chunk = body[idx:idx + 3800]
        if reply_to_message is not None and idx == 0:
            await reply_to_message.reply_text(chunk)
        else:
            await bot_or_msg.send_message(chat_id=chat_id, text=chunk)


def _find_recent_artifacts(since_ts: float) -> List[Path]:
    """Detect newly created PDF/Markdown reports generated during a remote Telegram task."""
    found: List[Path] = []
    for folder in (Path("workspace/reports"), Path("agent/data/missions"), Path("generated")):
        if not folder.exists() or not folder.is_dir():
            continue
        for f in folder.iterdir():
            if not f.is_file():
                continue
            if f.suffix.lower() in (".pdf",) and f.stat().st_mtime >= since_ts - 1.0:
                found.append(f)
    found.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return found


async def _execute_and_deliver(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    prompt_text: str,
    agent_id: Optional[str] = None,
    image_data: Optional[str] = None,
    ensure_pdf_if_research: bool = False,
) -> None:
    """Shared remote executor: dispatches text/image to the active or chosen agent & delivers results/PDFs."""
    chat = update.effective_chat
    chat_id = str(chat.id) if chat else ""
    target_msg = update.effective_message
    orchestrator = context.bot_data.get("orchestrator")

    if not orchestrator:
        if target_msg:
            await target_msg.reply_text("❌ Error: AI Agent not linked to Telegram.")
        return

    chosen_id = agent_id or (
        orchestrator.get_active_agent(chat_id) if hasattr(orchestrator, "get_active_agent") else "general"
    )
    catalog = getattr(orchestrator, "AGENTS_CATALOG", {})
    agent_name = (catalog.get(chosen_id) or {}).get("name", chosen_id.title())

    started_ts = time.time()
    status_msg = None
    if target_msg:
        status_msg = await target_msg.reply_text(f"⏳ [{agent_name}] Working on your request...")

    try:
        source_id = f"telegram:{chat_id}" if chat_id else "telegram"
        if hasattr(orchestrator, "process_input"):
            try:
                response = await orchestrator.process_input(
                    prompt_text,
                    image_data=image_data,
                    source=source_id,
                    agent_id=chosen_id,
                )
            except TypeError:
                response = await orchestrator.process_input(prompt_text, source=source_id, image_data=image_data)
        else:
            response = "❌ Agent orchestrator has no process_input method."

        if isinstance(response, dict):
            response_text = str(response.get("response") or response.get("plan_text") or response)
        else:
            response_text = str(response or "Done.")

        # If task generated a PDF report (or research prompt needs PDF), attach PDF directly to phone
        recent_pdfs = _find_recent_artifacts(started_ts)
        if ensure_pdf_if_research and not recent_pdfs:
            # Find any recently generated .md and convert to PDF cleanly
            for folder in (Path("workspace/reports"), Path("agent/data/missions")):
                if folder.exists():
                    mds = sorted(
                        [f for f in folder.glob("*.md") if f.stat().st_mtime >= started_ts - 1.0],
                        key=lambda p: p.stat().st_mtime,
                        reverse=True,
                    )
                    if mds:
                        from agent.skills.mission.skill import render_markdown_to_pdf
                        pdf_out = await render_markdown_to_pdf(str(mds[0]), title=f"Research Report: {prompt_text[:50]}")
                        if pdf_out and os.path.exists(pdf_out):
                            recent_pdfs.append(Path(pdf_out))
                        break

        if status_msg:
            try:
                await status_msg.delete()
            except Exception:
                pass

        if chat:
            await _send_chunked(context.bot, chat.id, response_text)
            for pdf_path in recent_pdfs[:2]:
                with open(pdf_path, "rb") as df:
                    await context.bot.send_document(
                        chat_id=chat.id,
                        document=df,
                        caption=f"📄 {pdf_path.name}",
                    )
    except Exception as exc:
        logger.error(f"Error processing telegram message: {exc}", exc_info=True)
        err_txt = f"❌ Error: {exc}"
        if status_msg:
            try:
                await status_msg.edit_text(err_txt[:3800])
                return
            except Exception:
                pass
        if target_msg:
            await target_msg.reply_text(err_txt[:3800])


# ==================== COMMAND HANDLERS ====================

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show mobile remote-control panel and current agent status."""
    user = update.effective_user
    chat_id = str(update.effective_chat.id) if update.effective_chat else ""
    orchestrator = context.bot_data.get("orchestrator")
    active_id = orchestrator.get_active_agent(chat_id) if orchestrator and hasattr(orchestrator, "get_active_agent") else "general"
    catalog = getattr(orchestrator, "AGENTS_CATALOG", {}) if orchestrator else {}
    active_name = (catalog.get(active_id) or {}).get("name", "Indra")

    text = (
        f"Hi {user.mention_html()}! You have full remote control from Telegram.\n\n"
        f"<b>Active Agent:</b> {active_name} (<code>{active_id}</code>)\n"
        "Tap any agent or quick action below, or type any task directly.\n"
        "Use /help for all commands."
    )
    await update.message.reply_html(text, reply_markup=build_control_keyboard(active_id))


async def cmd_help(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Comprehensive remote-control command reference."""
    help_text = (
        "🤖 *Indra Remote Control — All Commands*\n\n"
        "*Switch & Talk to Agents:*\n"
        "/agents or /menu — Open interactive control panel\n"
        "/agent `<name>` — Switch active agent (`indra`, `vayu`, `shilpi`, `kubera`, `vajra`, `setu`, `vani`)\n"
        "/indra `<msg>` — Home AI & deep tasks\n"
        "/vayu `<cmd>` — Direct PC & browser control\n"
        "/shilpi `<task>` — Coding & codebase engineer\n"
        "/kubera `<query>` — Trading & portfolio copilot\n"
        "/vajra `<query>` — Security & diagnostics (PHANTOM)\n"
        "/setu `<cmd>` — Workflows (`list` or `run <name>`)\n"
        "/vani `<prompt>` — Social/blog content generator\n\n"
        "*Tasks, Research & Files:*\n"
        "/research `<topic>` — Deep research + sends PDF report\n"
        "/task `<goal>` — Run full multi-step task\n"
        "/pc `<cmd>` — Control PC (apps, settings, volume, lock)\n"
        "/screenshot — Capture & receive desktop screen\n"
        "/files `[folder]` & /reports — Browse workspace & reports\n"
        "/getfile `<path>` — Download any workspace file to phone\n"
        "/workflows & /run `<name>` — List/run saved workflows\n"
        "/status | /stop | /skills | /pause | /resume | /kill"
    )
    await update.message.reply_markdown(help_text)


async def cmd_agents(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show interactive agent switcher + quick controls."""
    chat_id = str(update.effective_chat.id) if update.effective_chat else ""
    orchestrator = context.bot_data.get("orchestrator")
    active_id = orchestrator.get_active_agent(chat_id) if orchestrator and hasattr(orchestrator, "get_active_agent") else "general"
    catalog = getattr(orchestrator, "AGENTS_CATALOG", {}) if orchestrator else {}
    info = catalog.get(active_id, {"name": "Indra", "title": "Home Assistant"})
    await update.message.reply_text(
        f"Active Agent: {info['name']} — {info['title']}\nSelect an agent or quick action:",
        reply_markup=build_control_keyboard(active_id),
    )


async def cmd_agent_switch(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Switch persistent active agent: /agent shilpi"""
    orchestrator = context.bot_data.get("orchestrator")
    chat_id = str(update.effective_chat.id) if update.effective_chat else ""
    if not context.args:
        await cmd_agents(update, context)
        return
    requested = context.args[0].strip()
    if not orchestrator or not hasattr(orchestrator, "resolve_agent_id"):
        await update.message.reply_text("❌ Agent switcher unavailable.")
        return
    resolved = orchestrator.resolve_agent_id(requested)
    if not resolved:
        valid = ", ".join(name.lower() for _, name in [(k, v["name"]) for k, v in orchestrator.AGENTS_CATALOG.items()])
        await update.message.reply_text(f"⚠️ Unknown agent '{requested}'. Available: {valid}")
        return
    orchestrator.set_active_agent(chat_id, resolved)
    info = orchestrator.AGENTS_CATALOG[resolved]
    await update.message.reply_text(
        f"✅ Switched active agent to *{info['name']}* ({info['title']}). Send any message to talk to {info['name']}.",
        parse_mode="Markdown",
        reply_markup=build_control_keyboard(resolved),
    )


async def _direct_agent_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE, fixed_agent: str):
    if not context.args:
        orchestrator = context.bot_data.get("orchestrator")
        chat_id = str(update.effective_chat.id) if update.effective_chat else ""
        if orchestrator and hasattr(orchestrator, "set_active_agent"):
            orchestrator.set_active_agent(chat_id, fixed_agent)
            info = orchestrator.AGENTS_CATALOG[fixed_agent]
            await update.message.reply_text(
                f"✅ Switched active agent to {info['name']} ({info['title']}).",
                reply_markup=build_control_keyboard(fixed_agent),
            )
        return
    await _execute_and_deliver(update, context, " ".join(context.args), agent_id=fixed_agent)


async def cmd_indra(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "general")


async def cmd_vayu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "computer_control")


async def cmd_shilpi(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "coding")


async def cmd_kubera(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "trading")


async def cmd_vajra(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "hacking")


async def cmd_setu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "workflow")


async def cmd_vani(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await _direct_agent_cmd(update, context, "content_creator")


async def cmd_status(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show real system & agent status."""
    chat_id = str(update.effective_chat.id) if update.effective_chat else ""
    orchestrator = context.bot_data.get("orchestrator")
    if orchestrator and hasattr(orchestrator, "get_system_status"):
        st = orchestrator.get_system_status(chat_id)
        msg = (
            "✅ *NeuralAgent System Status*\n"
            f"• Active Agent: *{st['active_agent_name']}* (`{st['active_agent_id']}`)\n"
            f"• Primary LLM: `{st['model']}`\n"
            f"• Coding LLM: `{st['coding_model']}`\n"
            f"• Loaded Skills: `{st['skills_count']}`\n"
            f"• Saved Workflows: `{st['workflows_count']}`\n"
            f"• Execution Cancelled Flag: `{st['cancelled']}`"
        )
        await update.message.reply_markdown(msg, reply_markup=build_control_keyboard(st["active_agent_id"]))
        return
    await update.message.reply_text("✅ Agent is ONLINE")


async def cmd_task(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Execute any full task from phone."""
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /task <description>")
        return
    await _execute_and_deliver(update, context, " ".join(context.args), agent_id="general")


async def cmd_research(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Run deep research from phone and deliver editorial PDF."""
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /research <topic>")
        return
    topic = " ".join(context.args).strip()
    await _execute_and_deliver(
        update,
        context,
        f"research on {topic} and make a pdf",
        agent_id="general",
        ensure_pdf_if_research=True,
    )


async def cmd_pc(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Control desktop OS/apps/browser directly via Vayu."""
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /pc <command> (e.g. /pc open chrome)")
        return
    await _execute_and_deliver(update, context, " ".join(context.args), agent_id="computer_control")


async def cmd_screenshot(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Capture desktop screen and send directly to Telegram."""
    orchestrator = context.bot_data.get("orchestrator")
    path = orchestrator.take_screenshot() if orchestrator and hasattr(orchestrator, "take_screenshot") else None
    if not path:
        try:
            import pyautogui
            path = "temp_screenshot.png"
            pyautogui.screenshot().save(path)
        except Exception as e:
            await update.message.reply_text(f"❌ Screenshot failed: {e}")
            return
    try:
        with open(path, "rb") as img:
            await update.message.reply_photo(photo=img, caption=f"📸 Screen capture ({time.strftime('%H:%M:%S')})")
    except Exception as e:
        await update.message.reply_text(f"❌ Failed to send screenshot: {e}")


async def cmd_stop(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Stop currently running tasks and speech."""
    orchestrator = context.bot_data.get("orchestrator")
    if orchestrator and hasattr(orchestrator, "request_cancel"):
        orchestrator.request_cancel()
        await update.message.reply_text("⏹️ Cancel signal sent cleanly to active task & voice engine.")
    else:
        await update.message.reply_text("⚠️ Agent cancel handler not available.")


async def cmd_skills(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """List loaded skills."""
    orchestrator = context.bot_data.get("orchestrator")
    if orchestrator and hasattr(orchestrator, "list_skills"):
        skills = orchestrator.list_skills()
        if not skills:
            await update.message.reply_text("No skills loaded.")
            return
        lines = ["🛠 *Loaded Skills:*"]
        for s in skills:
            actions = ", ".join((s.get("actions") or [])[:5])
            lines.append(f"• `{s.get('name')}` ({s.get('health')}) — {actions}")
        await _send_chunked(context.bot, update.effective_chat.id, "\n".join(lines))
        return
    await update.message.reply_text("❌ Skills registry unavailable.")


async def cmd_workflows(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """List saved workflows (Setu)."""
    orchestrator = context.bot_data.get("orchestrator")
    wfs = orchestrator.list_workflows() if orchestrator and hasattr(orchestrator, "list_workflows") else []
    if not wfs:
        await update.message.reply_text("No saved workflows found. You can also send tasks directly with /task or /setu.")
        return
    lines = ["🔄 *Saved Workflows (use /run <name_or_id>):*"]
    for w in wfs[:25]:
        lines.append(f"• *{w.get('name')}* (`{w.get('id')}`) — {w.get('description') or ''}")
    await update.message.reply_markdown("\n".join(lines))


async def cmd_run_workflow(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Execute a saved workflow from phone."""
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /run <workflow name or id>")
        return
    orchestrator = context.bot_data.get("orchestrator")
    if not orchestrator or not hasattr(orchestrator, "run_workflow"):
        await update.message.reply_text("❌ Workflow engine unavailable.")
        return
    q = " ".join(context.args).strip()
    msg = await update.message.reply_text(f"🔄 Starting workflow '{q}'...")
    res = await orchestrator.run_workflow(q)
    await msg.edit_text(res[:3800])


async def cmd_files(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """List workspace or reports files."""
    orchestrator = context.bot_data.get("orchestrator")
    if not orchestrator or not hasattr(orchestrator, "list_files"):
        await update.message.reply_text("❌ File browser unavailable.")
        return
    rel = " ".join(context.args).strip() if context.args else ""
    items = orchestrator.list_files(rel)
    if not items:
        await update.message.reply_text(f"No files found in '{rel or '.'}'.")
        return
    lines = [f"📁 *Files in `{rel or '.'}` (use /getfile <path>):*"]
    for kind, p in items:
        icon = "📂" if kind == "dir" else "📄"
        lines.append(f"{icon} `{p}`")
    await update.message.reply_markdown("\n".join(lines))


async def cmd_reports(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Shortcut to list generated research & PDF reports."""
    context.args = ["workspace/reports"]
    await cmd_files(update, context)


async def cmd_getfile(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Send a workspace file to your phone."""
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /getfile <relative_path>")
        return
    orchestrator = context.bot_data.get("orchestrator")
    if not orchestrator or not hasattr(orchestrator, "resolve_safe_file"):
        await update.message.reply_text("❌ File transfer unavailable.")
        return
    rel = " ".join(context.args).strip()
    target = orchestrator.resolve_safe_file(rel)
    if not target:
        await update.message.reply_text(f"❌ File not found or outside workspace: {rel}")
        return
    with open(target, "rb") as f:
        await update.message.reply_document(document=f, caption=f"📎 {target.name}")


async def cmd_trading_passthrough(update: Update, context: ContextTypes.DEFAULT_TYPE, subcmd: str):
    """Route trading controls cleanly to Kubera / trading loop."""
    await _execute_and_deliver(update, context, f"/{subcmd}", agent_id="trading")


async def cmd_learning(update: Update, context: ContextTypes.DEFAULT_TYPE):
    orchestrator = context.bot_data.get("orchestrator")
    lm = getattr(orchestrator, "learning_manager", None) if orchestrator else None
    if lm and hasattr(lm, "get_stats"):
        await update.message.reply_text(f"🧠 Learning stats: {lm.get_stats()}")
    else:
        await update.message.reply_text("🧠 Learning engine active.")


async def cmd_chat(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("⚠️ Usage: /chat <message>")
        return
    await _execute_and_deliver(update, context, " ".join(context.args))


async def handle_callback_query(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle inline keyboard button taps on mobile."""
    query = update.callback_query
    if not query:
        return
    await query.answer()
    data = query.data or ""
    chat_id = str(update.effective_chat.id) if update.effective_chat else ""
    orchestrator = context.bot_data.get("orchestrator")

    if data.startswith("agent:"):
        aid = data.split(":", 1)[1]
        if orchestrator and hasattr(orchestrator, "set_active_agent"):
            resolved = orchestrator.set_active_agent(chat_id, aid)
            info = orchestrator.AGENTS_CATALOG.get(resolved, {"name": resolved, "title": ""})
            try:
                await query.edit_message_text(
                    f"✅ Active Agent: {info['name']} ({info['title']})\nType any prompt directly!",
                    reply_markup=build_control_keyboard(resolved),
                )
            except Exception:
                await context.bot.send_message(
                    chat_id=update.effective_chat.id,
                    text=f"✅ Switched to {info['name']} ({info['title']})",
                )
        return

    if data == "action:screenshot":
        path = orchestrator.take_screenshot() if orchestrator and hasattr(orchestrator, "take_screenshot") else None
        if path and os.path.exists(path):
            with open(path, "rb") as img:
                await context.bot.send_photo(chat_id=update.effective_chat.id, photo=img, caption="📸 Screen capture")
        else:
            await context.bot.send_message(chat_id=update.effective_chat.id, text="❌ Screenshot failed.")
        return

    if data == "action:status":
        if orchestrator and hasattr(orchestrator, "get_system_status"):
            st = orchestrator.get_system_status(chat_id)
            await context.bot.send_message(
                chat_id=update.effective_chat.id,
                text=(
                    f"✅ Online | Active: {st['active_agent_name']} | Model: {st['model']} | "
                    f"Skills: {st['skills_count']} | Workflows: {st['workflows_count']}"
                ),
            )
        return

    if data == "action:stop":
        if orchestrator and hasattr(orchestrator, "request_cancel"):
            orchestrator.request_cancel()
            await context.bot.send_message(chat_id=update.effective_chat.id, text="⏹️ Cancel signal sent cleanly.")
        return

    if data == "action:workflows":
        wfs = orchestrator.list_workflows() if orchestrator and hasattr(orchestrator, "list_workflows") else []
        text = "🔄 Saved Workflows:\n" + "\n".join(f"• {w.get('name')} ({w.get('id')})" for w in wfs[:15]) if wfs else "No saved workflows."
        await context.bot.send_message(chat_id=update.effective_chat.id, text=text)
        return

    if data == "action:reports":
        items = orchestrator.list_files("workspace/reports") if orchestrator and hasattr(orchestrator, "list_files") else []
        text = "📁 Reports (use /getfile <path>):\n" + "\n".join(f"• {p}" for _, p in items[:15]) if items else "No reports generated yet."
        await context.bot.send_message(chat_id=update.effective_chat.id, text=text)
        return


async def handle_text_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle natural-language phone commands and optional @agent prefixes."""
    if not update.message or not update.message.text:
        return
    text = update.message.text.strip()

    # Optional inline @agent prefix (e.g. "@shilpi refactor foo.py" or "@vayu open chrome")
    explicit_agent = None
    m = re.match(r"^@([a-zA-Z_]+)\s+([\s\S]+)$", text)
    if m:
        orchestrator = context.bot_data.get("orchestrator")
        if orchestrator and hasattr(orchestrator, "resolve_agent_id"):
            resolved = orchestrator.resolve_agent_id(m.group(1))
            if resolved:
                explicit_agent = resolved
                text = m.group(2).strip()

    is_res = bool(re.search(r"\b(?:research|reaserch)\b", text, re.I))
    await _execute_and_deliver(
        update,
        context,
        text,
        agent_id=explicit_agent,
        ensure_pdf_if_research=is_res,
    )


async def handle_photo_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle images sent from phone (charts, screenshots, photos)."""
    if not update.message or not update.message.photo:
        return
    caption = (update.message.caption or "Analyze this image in detail.").strip()
    try:
        photo = update.message.photo[-1]
        tg_file = await context.bot.get_file(photo.file_id)
        data = await tg_file.download_as_bytearray()
        b64 = base64.b64encode(bytes(data)).decode("ascii")
        await _execute_and_deliver(update, context, caption, image_data=b64)
    except Exception as e:
        await update.message.reply_text(f"❌ Failed to process photo: {e}")


async def handle_voice_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle Telegram voice notes from phone."""
    if not update.message or not update.message.voice:
        return
    orchestrator = context.bot_data.get("orchestrator")
    if not orchestrator or not hasattr(orchestrator, "transcribe_voice_file"):
        await update.message.reply_text("⚠️ Voice transcription unavailable; please send text.")
        return
    tmp_path = f"temp_tg_voice_{int(time.time())}.ogg"
    try:
        tg_file = await context.bot.get_file(update.message.voice.file_id)
        await tg_file.download_to_drive(tmp_path)
        transcript = await orchestrator.transcribe_voice_file(tmp_path)
        if not transcript:
            await update.message.reply_text("⚠️ Could not transcribe voice note cleanly; please type your command.")
            return
        await update.message.reply_text(f"🎤 Heard: \"{transcript}\"")
        await _execute_and_deliver(update, context, transcript)
    except Exception as e:
        await update.message.reply_text(f"❌ Voice note error: {e}")
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass


def setup_commands(application, auth_instance):
    """Register full mobile command, callback, media, and message handlers."""
    def auth(handler_func):
        return auth_instance.require_auth(handler_func)

    app = application
    app.add_handler(CommandHandler("start", auth(cmd_start)))
    app.add_handler(CommandHandler("menu", auth(cmd_start)))
    app.add_handler(CommandHandler("help", auth(cmd_help)))
    app.add_handler(CommandHandler("agents", auth(cmd_agents)))
    app.add_handler(CommandHandler("agent", auth(cmd_agent_switch)))

    # Direct per-agent shortcuts
    app.add_handler(CommandHandler("indra", auth(cmd_indra)))
    app.add_handler(CommandHandler("vayu", auth(cmd_vayu)))
    app.add_handler(CommandHandler("shilpi", auth(cmd_shilpi)))
    app.add_handler(CommandHandler("kubera", auth(cmd_kubera)))
    app.add_handler(CommandHandler("vajra", auth(cmd_vajra)))
    app.add_handler(CommandHandler("setu", auth(cmd_setu)))
    app.add_handler(CommandHandler("vani", auth(cmd_vani)))

    # Control & tasks
    app.add_handler(CommandHandler("status", auth(cmd_status)))
    app.add_handler(CommandHandler("task", auth(cmd_task)))
    app.add_handler(CommandHandler("research", auth(cmd_research)))
    app.add_handler(CommandHandler("pc", auth(cmd_pc)))
    app.add_handler(CommandHandler("screenshot", auth(cmd_screenshot)))
    app.add_handler(CommandHandler("screen", auth(cmd_screenshot)))
    app.add_handler(CommandHandler("stop", auth(cmd_stop)))
    app.add_handler(CommandHandler("cancel", auth(cmd_stop)))
    app.add_handler(CommandHandler("skills", auth(cmd_skills)))
    app.add_handler(CommandHandler("learning", auth(cmd_learning)))
    app.add_handler(CommandHandler("workflows", auth(cmd_workflows)))
    app.add_handler(CommandHandler("run", auth(cmd_run_workflow)))
    app.add_handler(CommandHandler("files", auth(cmd_files)))
    app.add_handler(CommandHandler("reports", auth(cmd_reports)))
    app.add_handler(CommandHandler("getfile", auth(cmd_getfile)))
    app.add_handler(CommandHandler("chat", auth(cmd_chat)))

    # Trading quick controls via Kubera
    for tr_cmd in ("trading", "positions", "pnl", "pause", "resume", "kill"):
        app.add_handler(CommandHandler(tr_cmd, auth(lambda u, c, sc=tr_cmd: cmd_trading_passthrough(u, c, sc))))

    # Inline button taps
    app.add_handler(CallbackQueryHandler(auth(handle_callback_query)))

    # Photos & Voice notes & Text messages
    app.add_handler(MessageHandler(filters.PHOTO, auth(handle_photo_message)))
    app.add_handler(MessageHandler(filters.VOICE, auth(handle_voice_message)))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, auth(handle_text_message)))
