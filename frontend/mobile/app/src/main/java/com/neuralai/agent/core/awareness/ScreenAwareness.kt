package com.neuralai.agent.core.awareness

import android.content.Context
import android.graphics.Rect
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/**
 * Semantic representation of a single live Accessibility UI node on screen (TalkBack / blind-mode tree).
 */
data class ScreenElement(
    val id: Int,
    val role: String,
    val label: String,
    val resourceId: String,
    val region: String,
    val bounds: Rect,
    val clickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean = false,
    val checked: Boolean? = null,
    val selected: Boolean = false,
    val sponsored: Boolean = false
) {
    val centerX: Float get() = bounds.exactCenterX()
    val centerY: Float get() = bounds.exactCenterY()

    fun toJsonObject(compact: Boolean = false): JSONObject {
        return JSONObject().apply {
            put("id", id)
            put("role", role)
            if (label.isNotBlank()) put("label", label)
            if (!compact && resourceId.isNotBlank()) put("resId", resourceId)
            put("region", region)
            if (!compact) {
                put("bounds", JSONArray(listOf(bounds.left, bounds.top, bounds.right, bounds.bottom)))
            }
            if (clickable) put("clickable", true)
            if (editable) put("editable", true)
            if (scrollable) put("scrollable", true)
            if (checked != null) put("checked", checked)
            if (selected) put("selected", true)
            if (sponsored) put("sponsored", true)
        }
    }
}

/**
 * Immutable real-time snapshot of the current foreground Android screen.
 */
data class ScreenSnapshot(
    val packageName: String,
    val appName: String,
    val normalizedAppKey: String,
    val screenWidth: Int,
    val screenHeight: Int,
    val timestampMs: Long,
    val hasFocusedInput: Boolean,
    val scrollable: Boolean,
    val elements: List<ScreenElement>
) {
    fun toJson(maxElements: Int = 42, compactForSmallLlm: Boolean = false): String {
        val arr = JSONArray()
        val chosen = selectKeyElements(maxElements)
        for (el in chosen) {
            arr.put(el.toJsonObject(compact = compactForSmallLlm))
        }
        return JSONObject().apply {
            put("app", appName)
            put("package", packageName)
            if (!compactForSmallLlm) {
                put("screenSize", "${screenWidth}x${screenHeight}")
            }
            put("scrollable", scrollable)
            put("hasFocusedInput", hasFocusedInput)
            put("elements", arr)
        }.toString()
    }

    fun toCompactLabelList(maxItems: Int = 14): String {
        return elements
            .filter { (it.clickable || it.editable) && it.label.isNotBlank() && !it.sponsored }
            .distinctBy { it.label.lowercase() }
            .take(maxItems)
            .joinToString(", ") { "${it.role}:${it.label.take(36)}" }
    }

    fun toReadableSummary(maxItems: Int = 18): String {
        val chosen = selectKeyElements(maxItems)
        if (chosen.isEmpty()) {
            return "You are currently in $appName, but no readable UI elements were exposed."
        }
        val lines = chosen.mapNotNull { el ->
            val clean = el.label.trim()
            if (clean.isBlank() && !el.editable) return@mapNotNull null
            val desc = clean.ifBlank { el.resourceId.ifBlank { "input field" } }
            "- [${el.role} #${el.id}] $desc (${el.region})"
        }
        return buildString {
            appendLine("Current app: $appName ($packageName)")
            append(lines.joinToString("\n"))
        }.trim()
    }

    private fun selectKeyElements(limit: Int): List<ScreenElement> {
        if (elements.size <= limit) return elements
        val priorityNav = elements.filter {
            it.role in setOf("tab", "search_button", "search_input", "switch", "checkbox", "ocr_text") ||
                it.region == "bottom_nav" ||
                it.region == "top_bar"
        }
        val otherInteractive = elements.filter {
            (it.clickable || it.editable || it.checked != null) && it !in priorityNav
        }
        val textOnly = elements.filter {
            !it.clickable && !it.editable && it.label.isNotBlank() && it !in priorityNav
        }
        val result = ArrayList<ScreenElement>(limit)
        result.addAll(priorityNav.take(limit))
        val rem1 = limit - result.size
        if (rem1 > 0) result.addAll(otherInteractive.take(rem1))
        val rem2 = limit - result.size
        if (rem2 > 0) result.addAll(textOnly.take(rem2))
        return result.sortedBy { it.id }
    }

    /**
     * Merges OCR text bounding boxes as clickable fallback nodes for custom/WebView canvases
     * that omit Accessibility labels.
     */
    fun withOcrElements(
        ocrItems: List<Pair<String, Rect>>,
        excludeBounds: Rect? = null
    ): ScreenSnapshot {
        if (ocrItems.isEmpty()) return this
        val existingLow = elements.map { it.label.lowercase() }
        val merged = elements.toMutableList()
        for ((txt, box) in ocrItems) {
            val clean = txt.trim().take(90)
            if (clean.length < 2) continue
            if (excludeBounds != null && excludeBounds.contains(box.centerX(), box.centerY())) {
                continue
            }
            val alreadyPresent = existingLow.any { it.contains(clean.lowercase()) } &&
                elements.any { Rect.intersects(it.bounds, box) }
            if (alreadyPresent) continue
            val cy = box.centerY()
            val reg = when {
                cy < screenHeight * 0.14f -> "top_bar"
                box.top >= screenHeight * 0.87f -> "bottom_nav"
                cy < screenHeight * 0.42f -> "upper"
                cy < screenHeight * 0.72f -> "middle"
                else -> "lower"
            }
            merged.add(
                ScreenElement(
                    id = merged.size,
                    role = "ocr_text",
                    label = clean,
                    resourceId = "",
                    region = reg,
                    bounds = box,
                    clickable = true,
                    editable = false
                )
            )
            if (merged.size >= 110) break
        }
        val reindexed = merged.mapIndexed { idx, el -> el.copy(id = idx) }
        return copy(elements = reindexed)
    }
}

/**
 * Shared real-time Accessibility Screen Awareness state updated whenever UI changes.
 */
object ScreenContextStore {
    private val _latestSnapshot = MutableStateFlow<ScreenSnapshot?>(null)
    val latestSnapshot: StateFlow<ScreenSnapshot?> = _latestSnapshot.asStateFlow()

    private val _latestExternalSnapshot = MutableStateFlow<ScreenSnapshot?>(null)
    val latestExternalSnapshot: StateFlow<ScreenSnapshot?> = _latestExternalSnapshot.asStateFlow()

    private val _latestJson = MutableStateFlow("")
    val latestJson: StateFlow<String> = _latestJson.asStateFlow()

    private const val SUTRA_PACKAGE = "com.neuralai.agent"
    private const val SYSTEM_UI_PACKAGE = "com.android.systemui"

    fun update(snapshot: ScreenSnapshot) {
        _latestSnapshot.value = snapshot
        _latestJson.value = snapshot.toJson()
        if (snapshot.packageName != SUTRA_PACKAGE &&
            snapshot.packageName != SYSTEM_UI_PACKAGE &&
            !ScreenActionMatcher.isLauncherApp(snapshot.packageName, snapshot.normalizedAppKey) &&
            snapshot.elements.isNotEmpty()
        ) {
            _latestExternalSnapshot.value = snapshot
        }
    }

    fun recentExternalApp(maxAgeMs: Long = 180_000L): ScreenSnapshot? {
        val snap = _latestExternalSnapshot.value ?: return null
        return if (System.currentTimeMillis() - snap.timestampMs <= maxAgeMs) snap else null
    }
}

/**
 * Deterministic fuzzy matching & spatial awareness utilities over a live [ScreenSnapshot].
 */
object ScreenActionMatcher {

    private val KNOWN_PACKAGE_KEYS = mapOf(
        "com.google.android.youtube" to ("YouTube" to "youtube"),
        "com.google.android.apps.youtube.music" to ("YouTube Music" to "youtube music"),
        "com.whatsapp" to ("WhatsApp" to "whatsapp"),
        "com.whatsapp.w4b" to ("WhatsApp Business" to "whatsapp"),
        "com.spotify.music" to ("Spotify" to "spotify"),
        "com.android.settings" to ("Settings" to "settings"),
        "com.android.chrome" to ("Chrome" to "chrome"),
        "com.instagram.android" to ("Instagram" to "instagram"),
        "com.android.vending" to ("Play Store" to "play store"),
        "com.google.android.gm" to ("Gmail" to "gmail"),
        "com.google.android.apps.maps" to ("Maps" to "maps"),
        "com.google.android.apps.messaging" to ("Messages" to "messages"),
        "com.android.dialer" to ("Phone" to "phone"),
        "com.google.android.dialer" to ("Phone" to "phone"),
        "org.telegram.messenger" to ("Telegram" to "telegram"),
        "org.telegram.plus" to ("Telegram" to "telegram"),
        "com.facebook.orca" to ("Messenger" to "messenger"),
        "com.snapchat.android" to ("Snapchat" to "snapchat"),
        "com.discord" to ("Discord" to "discord"),
        "com.neuralai.agent" to ("Sutra" to "sutra")
    )

    private val LAUNCHER_APP_NAMES = setOf(
        "system launcher", "launcher", "home screen", "one ui home",
        "pixel launcher", "poco launcher", "miui launcher", "trebuchet"
    )

    fun isLauncherApp(packageName: String, normalizedAppKey: String = ""): Boolean {
        val pkg = packageName.lowercase().trim()
        val key = normalizedAppKey.lowercase().trim()
        if (pkg.isBlank() || pkg == "unknown") return false
        if (key in LAUNCHER_APP_NAMES) return true
        return pkg.contains("launcher") ||
            pkg.contains("miui.home") ||
            pkg.endsWith(".home")
    }

    private val NOISE_WORDS = setOf(
        "the", "a", "an", "on", "in", "at", "to", "for", "of", "and", "please", "pls",
        "button", "icon", "tab", "page", "section", "menu", "bar", "option", "item",
        "screen", "this", "that", "here", "my", "current", "now", "tap", "click",
        "press", "open", "select", "choose", "hit", "play", "watch", "start", "enable", "turn"
    )

    private val SYNONYMS: Map<String, List<String>> = mapOf(
        "likes" to listOf("like", "thumbs up"),
        "like" to listOf("like", "thumbs up"),
        "dislike" to listOf("dislike", "thumbs down"),
        "notifications" to listOf("notification", "notifications", "bell"),
        "notification" to listOf("notification", "notifications", "bell"),
        "subs" to listOf("subscriptions", "subs"),
        "subscriptions" to listOf("subscriptions", "subs"),
        "sub" to listOf("subscribe", "subscriptions"),
        "subscribe" to listOf("subscribe"),
        "reels" to listOf("reels", "reel", "clips", "watch more reels"),
        "reel" to listOf("reels", "reel", "clips", "watch more reels"),
        "shorts" to listOf("shorts", "short", "reels"),
        "explore" to listOf("search and explore", "explore", "discover"),
        "comments" to listOf("comment", "comments"),
        "skip" to listOf("skip", "skip ad", "skip ads"),
        "mute" to listOf("mute", "unmute", "sound off"),
        "unmute" to listOf("unmute", "mute", "sound on"),
        "captions" to listOf("captions", "subtitles", "cc"),
        "cc" to listOf("captions", "subtitles", "cc"),
        "library" to listOf("you", "library", "profile"),
        "profile" to listOf("you", "profile", "account"),
        "autoplay" to listOf("autoplay"),
        "quality" to listOf("quality", "resolution"),
        "fullscreen" to listOf("fullscreen", "full screen", "enter fullscreen"),
        "back" to listOf("navigate up", "back"),
        "close" to listOf("close", "dismiss", "cancel", "clear"),
        "more" to listOf("more", "more options", "action menu"),
        "send" to listOf("send", "send message", "send button", "submit", "post"),
        "dm" to listOf("messages", "message", "unread messages", "direct", "inbox", "chat", "chats"),
        "dms" to listOf("messages", "message", "unread messages", "direct", "inbox", "chat", "chats"),
        "inbox" to listOf("messages", "unread messages", "direct", "inbox", "chats"),
        "chats" to listOf("chats", "messages", "unread messages", "direct", "inbox"),
        "messages" to listOf("messages", "unread messages", "direct", "inbox", "chat", "chats"),
        "message" to listOf("message", "messages", "unread messages", "direct", "inbox", "chat", "dm")
    )

    fun resolveAppNames(context: Context, packageName: String): Pair<String, String> {
        KNOWN_PACKAGE_KEYS[packageName]?.let { return it }
        val appLabel = try {
            val pm = context.packageManager
            val info = pm.getApplicationInfo(packageName, 0)
            pm.getApplicationLabel(info).toString().trim()
        } catch (_: Exception) {
            ""
        }
        val cleanDisplay = appLabel.ifBlank {
            packageName.substringAfterLast(".").replaceFirstChar { it.uppercase() }
        }
        return cleanDisplay to cleanDisplay.lowercase()
    }

    fun findBestMatchingElement(
        snapshot: ScreenSnapshot,
        rawTarget: String,
        clickableOnly: Boolean = true
    ): Pair<ScreenElement, Double>? {
        val cleaned = rawTarget.lowercase().trim()
        if (cleaned.isBlank()) return null

        val rawTokens = cleaned
            .split(Regex("[^a-z0-9+]+"))
            .filter { it.isNotBlank() && it !in NOISE_WORDS }

        val expandedTokens = if (rawTokens.isNotEmpty()) {
            rawTokens.flatMap { tok -> listOf(tok) + (SYNONYMS[tok] ?: emptyList()) }.distinct()
        } else {
            listOf(cleaned)
        }

        val preferTop = cleaned.contains("top") || cleaned.contains("upper")
        val preferBottom = cleaned.contains("bottom") || cleaned.contains("lower")
        val pool = if (clickableOnly) {
            snapshot.elements.filter { it.clickable || it.editable }
        } else {
            snapshot.elements
        }

        var bestEl: ScreenElement? = null
        var bestScore = 0.0

        for (el in pool) {
            val labelLow = el.label.lowercase()
            val resLow = el.resourceId.lowercase().replace("_", " ")
            val combined = "$labelLow $resLow".trim()
            if (combined.isBlank()) continue

            var score = 0.0
            val coreTarget = rawTokens.joinToString(" ")
            when {
                coreTarget.isNotBlank() && labelLow == coreTarget -> score += 1.0
                coreTarget.isNotBlank() && labelLow.startsWith(coreTarget) -> score += 0.88
                coreTarget.isNotBlank() && labelLow.contains(coreTarget) -> score += 0.78
                coreTarget.isNotBlank() && resLow.contains(coreTarget) -> score += 0.65
            }

            if (rawTokens.isNotEmpty()) {
                val matchedCount = rawTokens.count { tok ->
                    val syns = listOf(tok) + (SYNONYMS[tok] ?: emptyList())
                    syns.any { s ->
                        Regex("\\b${Regex.escape(s)}\\b").containsMatchIn(combined) ||
                            (s.length >= 4 && combined.contains(s))
                    }
                }
                val tokenRatio = matchedCount.toDouble() / rawTokens.size.toDouble()
                score = maxOf(score, tokenRatio * 0.82)
            } else if (expandedTokens.any { combined.contains(it) }) {
                score = maxOf(score, 0.70)
            }

            if (score <= 0.0) continue

            // Spatial & ad adjustments
            if (el.sponsored && !cleaned.contains("sponsor") && !cleaned.contains("shop")) {
                score -= 0.15
            }
            if (preferTop && (el.region == "top_bar" || el.region == "upper")) score += 0.10
            if (preferBottom && (el.region == "bottom_nav" || el.region == "lower")) score += 0.10
            if (el.role in setOf("tab", "button", "switch", "checkbox", "search_button")) score += 0.06
            if (el.editable && cleaned.contains("type")) score += 0.08

            if (score > bestScore) {
                bestScore = score
                bestEl = el
            }
        }

        val winner = bestEl ?: return null
        return winner to bestScore
    }

    fun findOrdinalContentCard(snapshot: ScreenSnapshot, indexZeroBased: Int): ScreenElement? {
        if (indexZeroBased < 0) return null
        val isBrowser = snapshot.packageName.lowercase() in setOf(
            "com.brave.browser", "com.android.chrome", "org.mozilla.firefox",
            "com.microsoft.emmx", "com.opera.browser", "com.sec.android.app.sbrowser"
        )
        val minTop = (snapshot.screenHeight * if (isBrowser) 0.14f else 0.08f).toInt()
        val maxCenterY = (snapshot.screenHeight * 0.94f).toInt()
        val minW = (snapshot.screenWidth * if (isBrowser) 0.25f else 0.34f).toInt()
        val minH = (snapshot.screenHeight * if (isBrowser) 0.022f else 0.065f).toInt()
        val allowedRoles = if (isBrowser) setOf("card", "list_item", "button", "link", "text") else setOf("card", "list_item", "button")

        val cards = snapshot.elements
            .filter { el ->
                val lowLabel = el.label.lowercase().trim()
                val browserFilterChip = isBrowser && (
                    lowLabel in setOf("all", "images", "videos", "news", "shopping", "forums", "short videos", "tools", "filters", "sign in", "home", "tabs", "menu") ||
                        el.resourceId.contains("url_bar", ignoreCase = true) ||
                        el.resourceId.contains("toolbar", ignoreCase = true)
                    )
                el.clickable &&
                    !el.sponsored &&
                    !el.editable &&
                    !browserFilterChip &&
                    el.bounds.top >= minTop &&
                    el.bounds.centerY() <= maxCenterY &&
                    el.bounds.width() >= minW &&
                    el.bounds.height() >= minH &&
                    el.role in allowedRoles
            }
            .sortedWith(compareBy<ScreenElement> { it.bounds.top / if (isBrowser) 60 else 120 }.thenBy { it.bounds.left })

        return cards.getOrNull(indexZeroBased)
    }

    fun findSearchTrigger(snapshot: ScreenSnapshot): ScreenElement? {
        return snapshot.elements.firstOrNull { el ->
            el.editable && (el.role == "search_input" || el.label.contains("search", ignoreCase = true) ||
                el.label.contains("find", ignoreCase = true) ||
                el.label.contains("filter", ignoreCase = true) ||
                el.label.contains("where", ignoreCase = true) ||
                el.label.contains("url", ignoreCase = true) ||
                el.resourceId.contains("search", ignoreCase = true) ||
                el.resourceId.contains("url_bar", ignoreCase = true))
        } ?: snapshot.elements.firstOrNull { el ->
            el.clickable && (el.role == "search_button" || el.label.equals("Search", ignoreCase = true) ||
                el.label.contains("search", ignoreCase = true) ||
                el.label.contains("ask meta ai", ignoreCase = true) ||
                el.label.contains("find", ignoreCase = true) ||
                el.resourceId.contains("search", ignoreCase = true) ||
                el.resourceId.contains("url_bar", ignoreCase = true))
        }
    }

    fun findEditableInput(snapshot: ScreenSnapshot, hint: String? = null): ScreenElement? {
        val editables = snapshot.elements.filter { it.editable }
        if (editables.isEmpty()) return null
        if (!hint.isNullOrBlank()) {
            val h = hint.lowercase().trim()
            editables.firstOrNull {
                it.label.lowercase().contains(h) || it.resourceId.lowercase().contains(h)
            }?.let { return it }
        }
        return editables.first()
    }

    fun findMessageInput(snapshot: ScreenSnapshot): ScreenElement? {
        val editables = snapshot.elements.filter { it.editable }
        if (editables.isEmpty()) return null
        val nonSearch = editables.filterNot {
            it.role == "search_input" ||
                it.resourceId.contains("search", ignoreCase = true) ||
                it.label.contains("search", ignoreCase = true) ||
                it.label.contains("ask meta ai", ignoreCase = true)
        }
        val pool = nonSearch.ifEmpty { return null }
        val scoreMsg: (ScreenElement) -> Int = { el ->
            val lowLabel = el.label.lowercase()
            val lowRes = el.resourceId.lowercase()
            var s = 0
            if (lowLabel.contains("message") || lowLabel.contains("reply") || lowLabel.contains("write a")) s += 4
            if (lowRes.contains("entry") || lowRes.contains("composer") || lowRes.contains("message") || lowRes.contains("chat")) s += 3
            if (el.region == "lower" || el.region == "bottom_nav" || el.bounds.top >= snapshot.screenHeight * 0.45f) s += 2
            s
        }
        return pool.maxByOrNull(scoreMsg)
    }

    fun findSendButton(snapshot: ScreenSnapshot): ScreenElement? {
        val candidates = snapshot.elements.filter { el ->
            el.clickable && !el.editable && !el.label.contains("send to", ignoreCase = true)
        }
        val scored = candidates.mapNotNull { el ->
            val lowLabel = el.label.lowercase().trim()
            val lowRes = el.resourceId.lowercase()
            var s = 0
            when {
                lowLabel == "send" -> s += 10
                lowLabel == "send message" || lowLabel == "send now" -> s += 9
                lowLabel.startsWith("send") && !lowLabel.contains("post") && !lowLabel.contains("reel") -> s += 6
            }
            if (lowRes == "send" || lowRes.endsWith("_send") || lowRes.contains("button_send") ||
                lowRes.contains("send_button") || lowRes.contains("composer_button_send") ||
                lowRes.contains("send_btn")
            ) {
                s += 8
            }
            if (s == 0) null
            else {
                if (el.region == "bottom_nav" || el.region == "lower" || el.bounds.top >= snapshot.screenHeight * 0.45f) {
                    s += 3
                }
                el to s
            }
        }
        return scored.maxByOrNull { it.second }?.first
    }

    fun findDirectMessagesTrigger(snapshot: ScreenSnapshot): ScreenElement? {
        val candidates = snapshot.elements.filter { it.clickable && !it.editable }
        return candidates.firstOrNull { el ->
            val lowRes = el.resourceId.lowercase()
            val lowLabel = el.label.lowercase()
            lowRes.contains("inbox") ||
                lowRes.contains("direct") ||
                lowLabel.contains("unread message") ||
                lowLabel == "direct" ||
                lowLabel == "messages" ||
                lowLabel == "chats"
        } ?: candidates.firstOrNull { el ->
            val lowLabel = el.label.lowercase()
            lowLabel.contains("message") && el.region == "top_bar"
        }
    }

    fun isWatchPlayerOnScreen(snapshot: ScreenSnapshot): Boolean {
        return snapshot.elements.any { el ->
            val lowLabel = el.label.lowercase().trim()
            val lowRes = el.resourceId.lowercase()
            lowLabel == "play video" ||
                lowLabel == "pause video" ||
                lowLabel == "replay video" ||
                lowLabel == "hide controls" ||
                lowLabel == "enter fullscreen" ||
                lowLabel == "exit fullscreen" ||
                lowLabel == "subscribe" ||
                lowLabel == "subscribed" ||
                lowLabel.contains("rewind 10") ||
                lowLabel.contains("fast forward 10") ||
                lowRes.contains("player_play_pause") ||
                lowRes.contains("watch_player") ||
                lowRes.contains("player_fragment") ||
                lowRes.contains("player_overlays") ||
                lowRes.contains("exo_play") ||
                lowRes.contains("exo_pause") ||
                lowRes.contains("watch_panel") ||
                lowRes.contains("watch_list")
        }
    }

    fun findMediaControlButton(snapshot: ScreenSnapshot, mode: String): ScreenElement? {
        val op = mode.lowercase().trim()
        val wantPlay = op == "play" || op == "resume" || op == "toggle"
        val wantPause = op == "pause" || op == "stop" || op == "toggle"
        val wantNext = op == "next" || op == "skip"
        val wantPrev = op == "previous" || op == "prev"

        val candidates = snapshot.elements.filter { el ->
            el.clickable && !el.editable && el.role != "card" &&
                !el.label.contains("play store", ignoreCase = true)
        }
        val scored = candidates.mapNotNull { el ->
            val lowLabel = el.label.lowercase().trim()
            val lowRes = el.resourceId.lowercase()
            var s = 0
            if (wantPlay) {
                when {
                    lowLabel == "play video" || lowLabel == "play" || lowLabel == "resume" -> s = maxOf(s, 12)
                    lowLabel == "replay video" || lowLabel == "replay" -> s = maxOf(s, 11)
                    lowRes.contains("play_pause") || lowRes.contains("exo_play") || lowRes.contains("play_button") -> s = maxOf(s, 9)
                }
            }
            if (wantPause) {
                when {
                    lowLabel == "pause video" || lowLabel == "pause" || lowLabel == "pause playback" -> s = maxOf(s, 12)
                    lowRes.contains("play_pause") || lowRes.contains("exo_pause") || lowRes.contains("pause_button") -> s = maxOf(s, 9)
                }
            }
            if (wantNext) {
                when {
                    lowLabel == "next video" || lowLabel == "next track" || lowLabel == "next" || lowLabel == "skip" -> s = maxOf(s, 12)
                    lowRes.contains("player_next") || lowRes.contains("exo_next") || lowRes.contains("next_button") -> s = maxOf(s, 9)
                }
            }
            if (wantPrev) {
                when {
                    lowLabel == "previous video" || lowLabel == "previous track" || lowLabel == "previous" -> s = maxOf(s, 12)
                    lowRes.contains("player_previous") || lowRes.contains("exo_prev") || lowRes.contains("prev_button") -> s = maxOf(s, 9)
                }
            }
            if (s == 0) null
            else {
                if (el.region == "upper" || el.region == "top_bar" || el.bounds.width() < snapshot.screenWidth * 0.50f) {
                    s += 2
                }
                el to s
            }
        }
        return scored.maxByOrNull { it.second }?.first
    }

    fun findMediaPlayerSurface(snapshot: ScreenSnapshot): ScreenElement? {
        return snapshot.elements.firstOrNull { el ->
            val lowRes = el.resourceId.lowercase()
            val lowLabel = el.label.lowercase()
            el.bounds.height() >= (snapshot.screenHeight * 0.14f).toInt() &&
                el.bounds.width() >= (snapshot.screenWidth * 0.60f).toInt() &&
                el.bounds.top <= (snapshot.screenHeight * 0.25f).toInt() &&
                (lowRes.contains("watch_player") ||
                    lowRes.contains("player_view") ||
                    lowRes.contains("player_overlays") ||
                    lowRes.contains("player_fragment") ||
                    lowRes.contains("exo_subtitles") ||
                    lowLabel.contains("video player"))
        }
    }
}
