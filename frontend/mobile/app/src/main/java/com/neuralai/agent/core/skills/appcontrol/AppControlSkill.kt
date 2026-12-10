package com.neuralai.agent.core.skills.appcontrol

import android.app.ActivityManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.neuralai.agent.core.awareness.ScreenActionMatcher
import com.neuralai.agent.core.awareness.ScreenContextStore
import com.neuralai.agent.core.awareness.ScreenElement
import com.neuralai.agent.core.awareness.ScreenSnapshot
import com.neuralai.agent.core.skills.vision.VisionEngine
import com.neuralai.agent.services.AccessibilityControlService
import com.neuralai.agent.services.SutraOverlayTouchBridge
import com.neuralai.agent.services.WakeWordService
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

@Singleton
class AppControlSkill @Inject constructor(
    @ApplicationContext private val context: Context
) {
    // Map of common app names to package names.
    private val appMap = mapOf(
        "whatsapp" to "com.whatsapp",
        "chrome" to "com.android.chrome",
        "brave" to "com.brave.browser",
        "brave browser" to "com.brave.browser",
        "edge" to "com.microsoft.emmx",
        "firefox" to "org.mozilla.firefox",
        "opera" to "com.opera.browser",
        "samsung internet" to "com.sec.android.app.sbrowser",
        "instagram" to "com.instagram.android",
        "youtube music" to "com.google.android.apps.youtube.music",
        "youtube" to "com.google.android.youtube",
        "camera" to "com.android.camera2",
        "settings" to "com.android.settings",
        "phone" to "com.android.dialer",
        "messages" to "com.google.android.apps.messaging",
        "gmail" to "com.google.android.gm",
        "maps" to "com.google.android.apps.maps",
        "google play store" to "com.android.vending",
        "play store" to "com.android.vending",
        "spotify" to "com.spotify.music",
        "telegram" to "org.telegram.messenger",
        "messenger" to "com.facebook.orca",
        "snapchat" to "com.snapchat.android",
        "discord" to "com.discord",
        // Marathi & Hindi Devanagari app aliases
        "इंस्टाग्राम" to "com.instagram.android",
        "ब्रेव्ह" to "com.brave.browser",
        "ब्रेव" to "com.brave.browser",
        "क्रोम" to "com.android.chrome",
        "गूगल क्रोम" to "com.android.chrome",
        "यूट्यूब" to "com.google.android.youtube",
        "युट्युब" to "com.google.android.youtube",
        "यूट्यूब म्युझिक" to "com.google.android.apps.youtube.music",
        "व्हाट्सएप" to "com.whatsapp",
        "व्हाट्सअप" to "com.whatsapp",
        "वॉट्सअप" to "com.whatsapp",
        "टेलिग्राम" to "org.telegram.messenger",
        "टेलीग्राम" to "org.telegram.messenger",
        "कॅमेरा" to "com.android.camera2",
        "कैमरा" to "com.android.camera2",
        "सेटिंग्ज" to "com.android.settings",
        "सेटिंग्स" to "com.android.settings",
        "सेटिंग" to "com.android.settings",
        "स्पॉटिफाय" to "com.spotify.music"
    )

    private fun startActivitySafely(intent: Intent): Boolean {
        return try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val wakeService = WakeWordService.instance.value
            val accService = accessibilityService
            when {
                wakeService != null -> wakeService.startActivity(intent)
                accService != null -> accService.startActivity(intent)
                else -> context.startActivity(intent)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Checks if [afterOpenVerb] starts with a known app name (e.g. "youtube", "youtube music",
     * "google play store") sorted longest-first so compound command splitting preserves multi-word names.
     */
    fun findLeadingKnownApp(afterOpenVerb: String): String? {
        val lower = afterOpenVerb.lowercase().trim()
        val sortedKeys = appMap.keys.sortedByDescending { it.length }
        for (key in sortedKeys) {
            if (lower == key || lower.startsWith("$key ")) {
                return key
            }
        }
        return null
    }

    /**
     * Finds a known app explicitly targeted via "on/in/via/using/from <app>" or "<open/launch/start> <app>".
     */
    fun findExplicitAppMention(text: String): String? {
        val normalized = text.lowercase()
            .replace(Regex("\\bwhats\\s+app\\b"), "whatsapp")
            .replace(Regex("\\s+"), " ")
            .trim()
        val sortedKeys = appMap.keys.sortedByDescending { it.length }
        for (key in sortedKeys) {
            val escaped = Regex.escape(key)
            val mentioned = Regex("\\b(?:on|in|via|using|from)\\s+$escaped\\b").containsMatchIn(normalized) ||
                Regex("^(?:open|launch|start)\\s+$escaped\\b").containsMatchIn(normalized)
            if (mentioned) return key
        }
        return null
    }

    fun findExplicitBrowserMention(text: String): String? {
        val low = text.lowercase()
        val browsers = listOf("brave browser", "brave", "chrome", "edge", "firefox", "opera", "samsung internet")
        return browsers.firstOrNull { low.contains(it) }
    }

    /**
     * Launches [browserName] and opens a new Private / Incognito tab via Chromium menu or tab switcher.
     */
    suspend fun openIncognitoTab(browserName: String): Boolean {
        val service = accessibilityService ?: return false
        val targetBrowser = browserName.lowercase().trim().ifBlank { "brave" }
        val browserPkg = findBestPackageForAppName(targetBrowser, requireLauncherIntent = true)
            ?: return false

        val alreadyInBrowser = service.captureScreenSnapshot()?.packageName == browserPkg
        if (!alreadyInBrowser) {
            if (!launchApp(targetBrowser)) return false
            for (attempt in 0 until 8) {
                delay(300L)
                if (service.captureScreenSnapshot()?.packageName == browserPkg) break
            }
            delay(450L)
        }

        // Strategy 1: Open 3-dot browser menu and tap "New private tab" / "New Incognito tab"
        val menuOpened = service.tapElementById("$browserPkg:id/menu_button") ||
            service.tapElementById("$browserPkg:id/menu_button_wrapper") ||
            service.tapElementById("$browserPkg:id/menu_badge") ||
            (tapMatchingElement("More options", minScore = 0.65) != null) ||
            (tapMatchingElement("Customize and control", minScore = 0.55) != null) ||
            (tapMatchingElement("Menu", minScore = 0.70) != null)

        if (menuOpened) {
            delay(700L)
            if (tapPrivateTabMenuOption(service, browserPkg)) {
                return true
            }
        }

        // Strategy 2: Open Tab Switcher -> look for Private/Incognito tab toggle or menu item
        val tabsOpened = service.tapElementById("$browserPkg:id/tab_switcher_button") ||
            service.tapElementById("$browserPkg:id/tab_switcher_toolbar") ||
            service.tapElementContains("Switch or close tabs")
        if (tabsOpened) {
            delay(650L)
            if (tapPrivateTabMenuOption(service, browserPkg)) {
                return true
            }
            val toggledPrivate = (tapMatchingElement("Private", minScore = 0.65) != null) ||
                (tapMatchingElement("Incognito", minScore = 0.65) != null) ||
                service.tapElementContains("Private") ||
                service.tapElementContains("Incognito")
            if (toggledPrivate) {
                delay(550L)
                val newTabTapped = service.tapElementById("$browserPkg:id/new_tab_button") ||
                    service.tapElementById("$browserPkg:id/new_tab_view") ||
                    (tapMatchingElement("New private tab", minScore = 0.55) != null) ||
                    (tapMatchingElement("New tab", minScore = 0.60) != null)
                if (newTabTapped) return true
            }
        }
        return false
    }

    private fun tapPrivateTabMenuOption(service: AccessibilityControlService, browserPkg: String): Boolean {
        if (service.tapElementById("$browserPkg:id/new_incognito_tab_menu_id")) {
            return true
        }
        val candidates = listOf(
            "New private tab",
            "New Private tab",
            "New incognito tab",
            "New Incognito tab",
            "New InPrivate tab",
            "Private tab",
            "Incognito tab",
            "नवीन खाजगी टॅब",
            "नया गुप्त टैब"
        )
        for (label in candidates) {
            if (service.tapElement(label) || service.tapElementContains(label)) {
                return true
            }
        }
        val snap = service.captureScreenSnapshot() ?: return false
        val hit = snap.elements.firstOrNull { el ->
            el.clickable && (
                el.resourceId.contains("incognito", ignoreCase = true) ||
                    el.resourceId.contains("private_tab", ignoreCase = true) ||
                    el.label.contains("private tab", ignoreCase = true) ||
                    el.label.contains("incognito", ignoreCase = true) ||
                    el.label.contains("inprivate", ignoreCase = true)
                )
        }
        return hit != null && service.performActionOnElement(hit, "click")
    }

    private val accessibilityService: AccessibilityControlService?
        get() = AccessibilityControlService.instance.value

    var lastLaunchedApp: String? = null
        private set

    fun isServiceActive(): Boolean {
        return accessibilityService != null
    }

    /**
     * Resolves [appName] to the highest-scoring installed package (exact label > prefix > word > substring).
     */
    private fun findBestPackageForAppName(appName: String, requireLauncherIntent: Boolean = false): String? {
        val lower = appName.lowercase().trim()
        if (lower.isBlank()) return null

        val pm = context.packageManager
        val knownPackage = appMap[lower]
        if (knownPackage != null && (!requireLauncherIntent || pm.getLaunchIntentForPackage(knownPackage) != null)) {
            return knownPackage
        }

        val wordRegex = Regex("\\b${Regex.escape(lower)}\\b")
        var bestPkg: String? = null
        var bestScore = 0
        for (app in pm.getInstalledApplications(0)) {
            if (requireLauncherIntent && pm.getLaunchIntentForPackage(app.packageName) == null) {
                continue
            }
            val label = pm.getApplicationLabel(app).toString().lowercase().trim()
            if (label.isBlank()) continue
            val score = when {
                label == lower -> 1000
                label.startsWith("$lower ") || label.startsWith(lower) -> 800 - label.length
                wordRegex.containsMatchIn(label) -> 600 - label.length
                label.contains(lower) -> 400 - label.length
                lower.contains(label) && label.length >= 3 -> 200 + label.length
                else -> 0
            }
            if (score > bestScore) {
                bestScore = score
                bestPkg = app.packageName
            }
        }
        return bestPkg
    }

    /**
     * Launches an application by common name or exact package name.
     * Priority: 1) Known appMap  2) Highest-scoring installed app label
     */
    fun launchApp(appName: String): Boolean {
        val lower = appName.lowercase().trim()
        val pkg = findBestPackageForAppName(lower, requireLauncherIntent = true) ?: return false
        val intent = context.packageManager.getLaunchIntentForPackage(pkg) ?: return false
        if (startActivitySafely(intent)) {
            lastLaunchedApp = lower
            return true
        }
        return false
    }

    /**
     * Searches inside the active/target app via native search deep-link first (for YouTube / Spotify),
     * falling back to UI Accessibility search box interaction.
     */
    suspend fun searchInApp(appName: String, query: String): Boolean {
        val cleanQuery = query.trim()
        if (cleanQuery.isBlank()) return false
        val lowerApp = appName.lowercase().trim()

        if (lowerApp.contains("youtube music")) {
            val musicUrl = "https://music.youtube.com/search?q=${Uri.encode(cleanQuery)}"
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(musicUrl)).apply {
                setPackage("com.google.android.apps.youtube.music")
            }
            if (intent.resolveActivity(context.packageManager) != null && startActivitySafely(intent)) {
                lastLaunchedApp = "youtube music"
                return true
            }
        } else if (lowerApp.contains("youtube")) {
            val ytUrl = "https://www.youtube.com/results?search_query=${Uri.encode(cleanQuery)}"
            val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(ytUrl)).apply {
                setPackage("com.google.android.youtube")
            }
            if (viewIntent.resolveActivity(context.packageManager) != null && startActivitySafely(viewIntent)) {
                lastLaunchedApp = "youtube"
                return true
            }
            val searchIntent = Intent(Intent.ACTION_SEARCH).apply {
                setPackage("com.google.android.youtube")
                putExtra("query", cleanQuery)
            }
            if (searchIntent.resolveActivity(context.packageManager) != null && startActivitySafely(searchIntent)) {
                lastLaunchedApp = "youtube"
                return true
            }
        } else if (lowerApp.contains("spotify")) {
            val spIntent = Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:${Uri.encode(cleanQuery)}")).apply {
                setPackage("com.spotify.music")
            }
            if (spIntent.resolveActivity(context.packageManager) != null && startActivitySafely(spIntent)) {
                lastLaunchedApp = "spotify"
                return true
            }
        } else if (lowerApp in setOf("brave", "brave browser", "chrome", "edge", "firefox", "opera", "samsung internet", "browser")) {
            val browserPkg = findBestPackageForAppName(lowerApp, requireLauncherIntent = true)
            val searchUrl = "https://www.google.com/search?q=${Uri.encode(cleanQuery)}"
            val webIntent = Intent(Intent.ACTION_VIEW, Uri.parse(searchUrl)).apply {
                if (!browserPkg.isNullOrBlank()) setPackage(browserPkg)
            }
            if (startActivitySafely(webIntent)) {
                lastLaunchedApp = lowerApp
                return true
            }
        }

        // General Accessibility Screen JSON fallback for ANY app (Settings, Chrome, Play Store, Instagram, etc.)
        val service = accessibilityService ?: return false
        val initialSnap = service.captureScreenSnapshot()
        if (initialSnap != null) {
            val trigger = ScreenActionMatcher.findSearchTrigger(initialSnap)
            if (trigger != null) {
                if (trigger.editable) {
                    return service.performActionOnElement(trigger, "type", cleanQuery)
                }
                if (service.performActionOnElement(trigger, "click")) {
                    delay(750L)
                    val freshSnap = service.captureScreenSnapshot()
                    val inputEl = freshSnap?.let { ScreenActionMatcher.findEditableInput(it, "search") }
                    if (inputEl != null && service.performActionOnElement(inputEl, "type", cleanQuery)) {
                        return true
                    }
                    return findAndType(null, cleanQuery)
                }
            }
        }

        service.tapElement("Search YouTube") ||
            service.tapElement("Search") ||
            service.tapElementContains("search") ||
            service.tapElement("🔍")
        delay(850L)
        return findAndType(null, cleanQuery)
    }

    fun extractCurrentBrowserUrl(): String? {
        return accessibilityService?.extractBrowserUrl()
    }

    /**
     * Collects visible readable text blocks from the foreground app (scrolling cleanly if requested).
     */
    suspend fun extractFullScreenText(maxScrolls: Int = 2): String {
        val service = accessibilityService ?: return ""
        val seen = LinkedHashSet<String>()
        seen.addAll(service.collectVisibleTextBlocks())
        repeat(maxScrolls) {
            if (!service.scrollDown()) return@repeat
            delay(850L)
            val nextBlocks = service.collectVisibleTextBlocks()
            if (nextBlocks.isEmpty()) return@repeat
            val before = seen.size
            seen.addAll(nextBlocks)
            if (seen.size == before) return@repeat
        }
        return seen.joinToString("\n\n").trim()
    }

    fun captureScreenSnapshot(): ScreenSnapshot? {
        return accessibilityService?.captureScreenSnapshot()
            ?: ScreenContextStore.recentExternalApp()
    }

    fun getLiveExternalAppName(): String? {
        val snap = accessibilityService?.captureScreenSnapshot() ?: return null
        if (snap.packageName == "com.neuralai.agent" ||
            snap.packageName == "com.android.systemui" ||
            ScreenActionMatcher.isLauncherApp(snap.packageName, snap.normalizedAppKey)
        ) {
            return null
        }
        return snap.normalizedAppKey.takeIf { it.isNotBlank() }
    }

    fun tapMatchingElement(targetQuery: String, minScore: Double = 0.50): ScreenElement? {
        val service = accessibilityService ?: return null
        val snap = service.captureScreenSnapshot() ?: return null
        val match = ScreenActionMatcher.findBestMatchingElement(snap, targetQuery, clickableOnly = true)
        val preview = snap.elements
            .filter { it.clickable && it.label.isNotBlank() }
            .take(12)
            .joinToString(" | ") { "${it.role}:${it.label.take(22)}" }
        android.util.Log.i(
            "AppControl",
            "tapMatchingElement('$targetQuery') pkg=${snap.packageName} count=${snap.elements.size} match=${match?.first?.label}@${match?.second} elems=[$preview]"
        )
        if (match == null || match.second < minScore) return null
        return if (service.performActionOnElement(match.first, "click")) match.first else null
    }

    fun performElementAction(
        snapshot: ScreenSnapshot,
        elementId: Int,
        action: String,
        text: String? = null,
        submitIme: Boolean = true
    ): Boolean {
        val service = accessibilityService ?: return false
        val el = snapshot.elements.firstOrNull { it.id == elementId } ?: return false
        return service.performActionOnElement(el, action, text, submitIme)
    }

    /**
     * Captures Accessibility Screen JSON and automatically enriches sparse/custom-canvas/WebView
     * screens with ML Kit OCR clickable text bounding boxes.
     */
    suspend fun captureRichScreenSnapshot(
        visionEngine: VisionEngine,
        forceOcr: Boolean = false
    ): ScreenSnapshot? {
        val service = accessibilityService ?: return ScreenContextStore.recentExternalApp()
        val snap = service.captureScreenSnapshot() ?: return ScreenContextStore.recentExternalApp()
        val labeledCount = snap.elements.count { it.label.isNotBlank() }
        if (!forceOcr && labeledCount >= 5) {
            return snap
        }
        val hidOverlay = SutraOverlayTouchBridge.isOverlayVisible()
        if (hidOverlay) {
            SutraOverlayTouchBridge.setHiddenForCapture(true)
            delay(100L)
        }
        val bitmap = try {
            suspendCancellableCoroutine<Bitmap?> { cont ->
                service.captureScreen { bmp -> cont.resume(bmp) }
            }
        } finally {
            if (hidOverlay) {
                SutraOverlayTouchBridge.setHiddenForCapture(false)
            }
        } ?: return snap
        return try {
            val ocr = visionEngine.readText(bitmap) ?: return snap
            val lines = mutableListOf<Pair<String, android.graphics.Rect>>()
            for (block in ocr.textBlocks) {
                for (line in block.lines) {
                    val box = line.boundingBox ?: continue
                    val txt = line.text.trim()
                    if (txt.isNotBlank()) lines.add(txt to box)
                }
            }
            val merged = snap.withOcrElements(
                ocrItems = lines,
                excludeBounds = if (hidOverlay) SutraOverlayTouchBridge.getCardBounds() else null
            )
            merged
        } catch (_: Exception) {
            snap
        } finally {
            try { bitmap.recycle() } catch (_: Exception) {}
        }
    }

    fun tapNormalized(xFraction: Float, yFraction: Float): Boolean {
        val service = accessibilityService ?: return false
        return service.tapNormalized(xFraction, yFraction)
    }

    fun swipeLeft(): Boolean {
        val service = accessibilityService ?: return false
        val dm = context.resources.displayMetrics
        return service.swipe(
            dm.widthPixels * 0.82f,
            dm.heightPixels * 0.50f,
            dm.widthPixels * 0.18f,
            dm.heightPixels * 0.50f
        )
    }

    fun swipeRight(): Boolean {
        val service = accessibilityService ?: return false
        val dm = context.resources.displayMetrics
        return service.swipe(
            dm.widthPixels * 0.18f,
            dm.heightPixels * 0.50f,
            dm.widthPixels * 0.82f,
            dm.heightPixels * 0.50f
        )
    }

    /**
     * Finds a matching Switch/CheckBox or setting row on screen and toggles it to [desiredOn] (or toggles if null).
     */
    fun toggleSettingSwitchOnScreen(settingHint: String, desiredOn: Boolean? = null): Boolean {
        val service = accessibilityService ?: return false
        val snap = service.captureScreenSnapshot() ?: return false
        val switches = snap.elements.filter {
            it.role in setOf("switch", "checkbox") || (it.checked != null && it.clickable)
        }
        val bestSwitch = if (switches.isNotEmpty()) {
            val subSnap = snap.copy(elements = switches)
            ScreenActionMatcher.findBestMatchingElement(subSnap, settingHint, clickableOnly = true)
        } else {
            null
        }
        val target = bestSwitch?.takeIf { it.second >= 0.42 }?.first
            ?: ScreenActionMatcher.findBestMatchingElement(snap, settingHint, clickableOnly = true)
                ?.takeIf { it.second >= 0.52 }?.first
            ?: return false

        if (desiredOn != null && target.checked != null && target.checked == desiredOn) {
            return true
        }
        return service.performActionOnElement(target, "click")
    }

    /**
     * Polls until the N-th search result item or content card renders on screen, then taps it.
     * Scrolls down slightly once mid-wait in case a tall Sponsored banner pushes results below fold.
     */
    suspend fun tapSearchResult(indexZeroBased: Int, timeoutMs: Long = 6500L): Boolean {
        val service = accessibilityService ?: return false
        val startMs = System.currentTimeMillis()
        val deadline = startMs + timeoutMs
        var scrolledOnce = false
        while (true) {
            if (service.tapSearchResultAt(indexZeroBased)) {
                return true
            }
            val snap = service.captureScreenSnapshot()
            val card = snap?.let { ScreenActionMatcher.findOrdinalContentCard(it, indexZeroBased) }
            if (card != null && service.performActionOnElement(card, "click")) {
                return true
            }
            val now = System.currentTimeMillis()
            if (!scrolledOnce && now - startMs >= 2000L) {
                scrolledOnce = true
                service.scrollDown()
                delay(700L)
                continue
            }
            if (now >= deadline) {
                return false
            }
            delay(450L)
        }
    }

    /**
     * Redirect user to Accessibility Settings
     */
    fun openAccessibilitySettings() {
        try {
            val intent = Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val wakeService = WakeWordService.instance.value
            val accService = accessibilityService
            when {
                wakeService != null -> wakeService.startActivity(intent)
                accService != null -> accService.startActivity(intent)
                else -> context.startActivity(intent)
            }
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    /**
     * Reads all interactable elements currently visible on the screen as structured awareness text.
     */
    fun readScreen(): String {
        val service = accessibilityService ?: return "Error: Accessibility Service not active."
        val snap = service.captureScreenSnapshot()
        if (snap != null && snap.elements.isNotEmpty()) {
            return snap.toReadableSummary()
        }
        val elements = service.getScreenContent()
        if (elements.isEmpty()) return "Screen is empty or cannot be read."
        return elements.joinToString("\n") { it.toString() }
    }

    /**
     * Taps an element matching the exact or partial text.
     */
    fun tapOnScreen(text: String): Boolean {
        val service = accessibilityService ?: return false
        return service.tapElement(text)
    }

    /**
     * Taps at absolute screen coordinates.
     */
    fun tapAt(x: Float, y: Float): Boolean {
        val service = accessibilityService ?: return false
        return service.tapCoordinates(x, y)
    }

    /**
     * Types text into the currently focused input field.
     */
    fun typeInto(text: String): Boolean {
        val service = accessibilityService ?: return false
        return service.typeText(text)
    }

    /**
     * Swipes up (scrolls down the page).
     */
    fun swipeUp(): Boolean {
        val service = accessibilityService ?: return false
        return service.scrollDown() // semantic inverse matches user intention usually
    }

    /**
     * Swipes down (scrolls up the page).
     */
    fun swipeDown(): Boolean {
        val service = accessibilityService ?: return false
        return service.scrollUp()
    }

    fun goBack(): Boolean {
        return accessibilityService?.pressBack() ?: false
    }

    fun goHome(): Boolean {
        return accessibilityService?.pressHome() ?: false
    }
    
    fun openNotifications(): Boolean {
        return accessibilityService?.openNotifications() ?: false
    }

    /**
     * Opens the Play Store to install an app by name.
     */
    fun installApp(appName: String): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("market://search?q=$appName"))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val wakeService = WakeWordService.instance.value
            val accService = accessibilityService
            when {
                wakeService != null -> wakeService.startActivity(intent)
                accService != null -> accService.startActivity(intent)
                else -> context.startActivity(intent)
            }
            true
        } catch (e: Exception) {
            try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/search?q=$appName"))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                val wakeService = WakeWordService.instance.value
                val accService = accessibilityService
                when {
                    wakeService != null -> wakeService.startActivity(intent)
                    accService != null -> accService.startActivity(intent)
                    else -> context.startActivity(intent)
                }
                true
            } catch (_: Exception) { false }
        }
    }

    /**
     * Uninstalls an app by package name or display name.
     */
    fun uninstallApp(appName: String): Boolean {
        val packageName = findBestPackageForAppName(appName)

        if (packageName != null) {
            return try {
                val intent = Intent(Intent.ACTION_DELETE, Uri.parse("package:$packageName"))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                val wakeService = WakeWordService.instance.value
                val accService = accessibilityService
                when {
                    wakeService != null -> wakeService.startActivity(intent)
                    accService != null -> accService.startActivity(intent)
                    else -> context.startActivity(intent)
                }
                true
            } catch (_: Exception) { false }
        }
        return false
    }

    /**
     * Triggers an OS-level screenshot (saving to system Pictures/Screenshots), falling back to
     * Accessibility Bitmap capture + MediaStore PNG write when global screenshot isn't supported.
     */
    suspend fun captureAndSaveScreenshot(): Boolean {
        val service = accessibilityService ?: return false
        val hidOverlay = SutraOverlayTouchBridge.isOverlayVisible()
        if (hidOverlay) {
            SutraOverlayTouchBridge.setHiddenForCapture(true)
            delay(100L)
        }
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && service.takeScreenshotGlobal()) {
                delay(150L)
                return true
            }
            val bitmap = suspendCancellableCoroutine<Bitmap?> { cont ->
                service.captureScreen { bmp -> cont.resume(bmp) }
            } ?: return false
            saveBitmapToGallery(bitmap)
        } finally {
            if (hidOverlay) {
                SutraOverlayTouchBridge.setHiddenForCapture(false)
            }
        }
    }

    private fun saveBitmapToGallery(bitmap: Bitmap): Boolean {
        return try {
            val fileName = "Sutra_${System.currentTimeMillis()}.png"
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        "${Environment.DIRECTORY_PICTURES}/Screenshots"
                    )
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: return false
            resolver.openOutputStream(uri)?.use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            } ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Takes a screenshot via the AccessibilityService API.
     */
    fun takeScreenshot(callback: ((Bitmap?) -> Unit)? = null) {
        val service = accessibilityService
        if (service != null) {
            service.captureScreen(callback)
        } else {
            callback?.invoke(null)
        }
    }

    /**
     * Finds an editable text field and types into it, falling back to live Screen JSON matching.
     */
    fun findAndType(hint: String?, text: String, submitIme: Boolean = true): Boolean {
        val service = accessibilityService ?: return false
        if (service.findEditableAndType(hint, text, submitIme)) {
            return true
        }
        val snap = service.captureScreenSnapshot() ?: return false
        val target = ScreenActionMatcher.findMessageInput(snap)
            ?: ScreenActionMatcher.findEditableInput(snap, hint)
            ?: return false
        return service.performActionOnElement(target, "type", text, submitIme)
    }

    /**
     * Clicks the active chat / form Send button using Screen JSON, known IDs, or IME enter fallback.
     */
    fun tapSendButtonOnScreen(): Boolean {
        val service = accessibilityService ?: return false
        val snap = service.captureScreenSnapshot()
        val sendBtn = snap?.let { ScreenActionMatcher.findSendButton(it) }
        if (sendBtn != null && service.performActionOnElement(sendBtn, "click")) {
            return true
        }
        if (tapMatchingElement("Send", minScore = 0.48) != null) {
            return true
        }
        val sendIds = listOf(
            "com.whatsapp:id/send",
            "com.instagram.android:id/row_thread_composer_button_send",
            "com.google.android.apps.messaging:id/send_message_button_icon"
        )
        for (id in sendIds) {
            if (service.tapElementById(id)) return true
        }
        if (service.tapElement("Send")) return true
        return service.pressImeEnter()
    }

    fun isWatchPlayerActive(): Boolean {
        val snap = accessibilityService?.captureScreenSnapshot() ?: return false
        return ScreenActionMatcher.isWatchPlayerOnScreen(snap)
    }

    /**
     * Plays, pauses, toggles, or skips foreground video/audio playback using live Screen JSON.
     * On video watch pages where overlay HUD controls auto-hide (e.g., YouTube), wakes the
     * player controls first before tapping Play/Pause. Returns null when no on-screen control fits.
     */
    suspend fun controlMediaPlaybackOnScreen(action: String): String? {
        val service = accessibilityService ?: return null
        val lower = action.lowercase().trim()
        val op = when {
            lower.contains("play pause") || lower.contains("play/pause") ||
                lower.contains("play or pause") || lower.contains("pause or play") ||
                lower.contains("toggle") -> "toggle"
            lower.contains("pause") || lower.contains("stop") -> "pause"
            lower.contains("next") || lower.contains("skip") -> "next"
            lower.contains("previous") || lower.contains("prev") -> "previous"
            else -> "play"
        }

        fun tryOperateOnSnapshot(snap: ScreenSnapshot): String? {
            if (op == "play") {
                val playBtn = ScreenActionMatcher.findMediaControlButton(snap, "play")
                if (playBtn != null && service.performActionOnElement(playBtn, "click")) {
                    return "Playing video."
                }
                if (ScreenActionMatcher.findMediaControlButton(snap, "pause") != null) {
                    return "Video is already playing."
                }
                return null
            }
            if (op == "pause") {
                val pauseBtn = ScreenActionMatcher.findMediaControlButton(snap, "pause")
                if (pauseBtn != null && service.performActionOnElement(pauseBtn, "click")) {
                    return "Paused video."
                }
                if (ScreenActionMatcher.findMediaControlButton(snap, "play") != null) {
                    return "Video is already paused."
                }
                return null
            }
            val btn = ScreenActionMatcher.findMediaControlButton(snap, op) ?: return null
            if (!service.performActionOnElement(btn, "click")) return null
            return when (op) {
                "next" -> "Skipped to next."
                "previous" -> "Playing previous."
                else -> if (btn.label.contains("pause", ignoreCase = true)) "Paused video." else "Playing video."
            }
        }

        val initialSnap = service.captureScreenSnapshot() ?: return null
        if (initialSnap.packageName == "com.neuralai.agent" ||
            initialSnap.packageName == "com.android.systemui" ||
            ScreenActionMatcher.isLauncherApp(initialSnap.packageName, initialSnap.normalizedAppKey)
        ) {
            return null
        }

        tryOperateOnSnapshot(initialSnap)?.let { return it }

        // If player HUD controls faded out on a watch page, tap player viewport once to reveal them.
        if (ScreenActionMatcher.isWatchPlayerOnScreen(initialSnap) && op in setOf("play", "pause", "toggle", "next", "previous")) {
            val surface = ScreenActionMatcher.findMediaPlayerSurface(initialSnap)
            val woke = when {
                surface != null -> service.performActionOnElement(surface, "click")
                initialSnap.normalizedAppKey == "youtube" -> service.tapNormalized(0.50f, 0.19f)
                else -> false
            }
            if (woke) {
                delay(500L)
                val revealedSnap = service.captureScreenSnapshot()
                if (revealedSnap != null) {
                    tryOperateOnSnapshot(revealedSnap)?.let { return it }
                }
            }
        }

        return null
    }

    /**
     * Universal Screen-JSON-driven flow to send a message to [contactQuery] inside [appName]
     * (e.g., Instagram, Telegram, Messenger, Messages, Snapchat, Discord).
     */
    suspend fun sendMessageInApp(
        appName: String,
        contactQuery: String,
        message: String,
        visionEngine: VisionEngine
    ): String {
        val cleanApp = appName.lowercase().trim()
        val cleanContact = contactQuery.trim()
        val cleanMsg = message.trim()
        if (cleanContact.isBlank()) {
            return "Please tell me who to message on $appName."
        }
        val service = accessibilityService
            ?: return "⚠️ Accessibility Service not enabled. Please enable Sutra in Settings > Accessibility."

        var snap = service.captureScreenSnapshot()
        val targetPkg = appMap[cleanApp]
        val alreadyInApp = snap != null && (
            (targetPkg != null && snap.packageName == targetPkg) ||
                snap.normalizedAppKey.equals(cleanApp, ignoreCase = true) ||
                snap.appName.contains(cleanApp, ignoreCase = true)
            )
        if (!alreadyInApp) {
            if (!launchApp(cleanApp)) {
                return "Could not find $appName on this device."
            }
            delay(1900L)
            snap = service.captureScreenSnapshot()
        }

        val displayApp = snap?.appName?.ifBlank { appName } ?: appName

        // Step 1: Check whether a chat composer is already open (for target contact vs someone else).
        var inTargetChat = false
        if (snap != null && ScreenActionMatcher.findMessageInput(snap) != null) {
            val topMatchesContact = snap.elements.any { el ->
                (el.region == "top_bar" || el.region == "upper") &&
                    el.label.contains(cleanContact, ignoreCase = true)
            }
            if (topMatchesContact) {
                inTargetChat = true
            } else {
                service.pressBack()
                delay(950L)
                snap = service.captureScreenSnapshot()
            }
        }

        // Step 2: Navigate to Direct Messages / Inbox if an inbox button is visible (or return to Home tab first).
        if (!inTargetChat && snap != null) {
            var dmTrigger = ScreenActionMatcher.findDirectMessagesTrigger(snap)
            if (dmTrigger == null && ScreenActionMatcher.findSearchTrigger(snap) == null) {
                val homeTab = ScreenActionMatcher.findBestMatchingElement(snap, "Home", clickableOnly = true)
                    ?.takeIf { it.second >= 0.75 && it.first.region == "bottom_nav" }?.first
                if (homeTab != null && service.performActionOnElement(homeTab, "click")) {
                    delay(950L)
                    snap = service.captureScreenSnapshot()
                    dmTrigger = snap?.let { ScreenActionMatcher.findDirectMessagesTrigger(it) }
                }
            }
            if (dmTrigger != null && service.performActionOnElement(dmTrigger, "click")) {
                delay(1250L)
                snap = service.captureScreenSnapshot()
            }
        }

        // Step 3: Pick contact directly from Inbox list OR search for contact in Inbox/App Search.
        val listSnap = snap
        if (!inTargetChat && listSnap != null) {
            val dmListCandidates = listSnap.elements.filter { el ->
                !el.editable &&
                    el.clickable &&
                    el.bounds.top >= (listSnap.screenHeight * 0.20f).toInt() &&
                    !el.label.contains("meta ai", ignoreCase = true) &&
                    !el.label.contains("story", ignoreCase = true) &&
                    !el.label.contains("unread message", ignoreCase = true)
            }
            val directRow = if (dmListCandidates.isNotEmpty() && ScreenActionMatcher.findDirectMessagesTrigger(listSnap) == null) {
                ScreenActionMatcher.findBestMatchingElement(
                    listSnap.copy(elements = dmListCandidates),
                    cleanContact,
                    clickableOnly = true
                )?.takeIf { it.second >= 0.72 }?.first
            } else {
                null
            }

            if (directRow != null && service.performActionOnElement(directRow, "click")) {
                delay(1150L)
            } else {
                val searchTrigger = ScreenActionMatcher.findSearchTrigger(listSnap)
                if (searchTrigger == null) {
                    return "Could not find DM inbox or search in $displayApp."
                }
                val typedSearch = if (searchTrigger.editable) {
                    service.performActionOnElement(searchTrigger, "type", cleanContact, submitIme = false)
                } else {
                    if (!service.performActionOnElement(searchTrigger, "click")) {
                        return "Could not open search in $displayApp."
                    }
                    delay(850L)
                    val searchScreen = service.captureScreenSnapshot()
                    val searchBox = searchScreen?.let { ScreenActionMatcher.findEditableInput(it) }
                    if (searchBox != null && service.performActionOnElement(searchBox, "type", cleanContact, submitIme = false)) {
                        true
                    } else {
                        delay(350L)
                        service.findEditableAndType(null, cleanContact, submitIme = false)
                    }
                }
                if (!typedSearch) {
                    return "Could not search for \"$cleanContact\" in $displayApp."
                }
                delay(1450L)

                var openedContact = false
                for (attempt in 0..1) {
                    val resultSnap = captureRichScreenSnapshot(visionEngine) ?: service.captureScreenSnapshot()
                    val rows = resultSnap?.elements?.filter { el ->
                        !el.editable &&
                            el.clickable &&
                            el.bounds.top >= (resultSnap.screenHeight * 0.14f).toInt() &&
                            !el.label.contains("meta ai", ignoreCase = true) &&
                            !el.label.contains("ask meta", ignoreCase = true)
                    }.orEmpty()
                    val matchedRow = if (resultSnap != null && rows.isNotEmpty()) {
                        ScreenActionMatcher.findBestMatchingElement(
                            resultSnap.copy(elements = rows),
                            cleanContact,
                            clickableOnly = true
                        )?.takeIf { it.second >= 0.45 }?.first
                    } else {
                        null
                    }
                    if (matchedRow != null && service.performActionOnElement(matchedRow, "click")) {
                        openedContact = true
                        break
                    }
                    if (service.tapListItem(cleanContact)) {
                        openedContact = true
                        break
                    }
                    if (attempt == 0) delay(950L)
                }
                if (!openedContact) {
                    return "Could not find \"$cleanContact\" in $displayApp."
                }
                delay(1150L)
            }
        }

        // Step 4: If tapping the user landed on their Profile instead of direct chat, tap "Message".
        var chatSnap = service.captureScreenSnapshot()
        if (chatSnap != null && ScreenActionMatcher.findMessageInput(chatSnap) == null) {
            val profileMsgBtn = ScreenActionMatcher.findBestMatchingElement(chatSnap, "Message", clickableOnly = true)
                ?.takeIf { it.second >= 0.72 }?.first
            if (profileMsgBtn != null && service.performActionOnElement(profileMsgBtn, "click")) {
                delay(1150L)
                chatSnap = service.captureScreenSnapshot()
            }
        }

        if (cleanMsg.isBlank()) {
            return "Opened $cleanContact's chat on $displayApp. Tell me what message to send."
        }

        // Step 5: Type into chat composer without IME submit, then click Send.
        val msgBox = chatSnap?.let { ScreenActionMatcher.findMessageInput(it) }
        val typedMsg = if (msgBox != null) {
            service.performActionOnElement(msgBox, "type", cleanMsg, submitIme = false)
        } else {
            findAndType("Message", cleanMsg, submitIme = false)
        }
        if (!typedMsg) {
            return "Opened $cleanContact's chat on $displayApp, but could not find the message box."
        }
        delay(650L)
        return if (tapSendButtonOnScreen()) {
            "Sent \"$cleanMsg\" to $cleanContact on $displayApp."
        } else {
            "Typed \"$cleanMsg\" for $cleanContact on $displayApp, but could not press Send."
        }
    }

    /**
     * Custom swipe gesture at specific coordinates.
     */
    fun swipeGesture(startX: Float, startY: Float, endX: Float, endY: Float): Boolean {
        val service = accessibilityService ?: return false
        return service.swipe(startX, startY, endX, endY)
    }

    /**
     * Force-stops an application by package name or display name.
     */
    fun closeApp(appName: String): Boolean {
        val packageName = findBestPackageForAppName(appName)
        if (packageName != null) {
            try {
                val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                am.killBackgroundProcesses(packageName)
                return true
            } catch (_: Exception) { }
        }
        // Fallback: press Back + Home to leave the app
        goBack()
        goHome()
        return true
    }

    /**
     * Long-presses an element matching the text.
     */
    fun longPressOnScreen(text: String): Boolean {
        val service = accessibilityService ?: return false
        return service.longClickElement(text)
    }
}
