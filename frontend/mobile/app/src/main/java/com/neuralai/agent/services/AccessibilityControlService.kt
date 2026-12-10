package com.neuralai.agent.services

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.core.content.ContextCompat
import com.neuralai.agent.core.awareness.ScreenActionMatcher
import com.neuralai.agent.core.awareness.ScreenContextStore
import com.neuralai.agent.core.awareness.ScreenElement
import com.neuralai.agent.core.awareness.ScreenSnapshot
import com.neuralai.agent.core.skills.appcontrol.UIElement
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class AccessibilityControlService : AccessibilityService() {

    companion object {
        private val _instance = MutableStateFlow<AccessibilityControlService?>(null)
        val instance: StateFlow<AccessibilityControlService?> = _instance.asStateFlow()

        @Volatile
        private var lastReviveAttemptMs: Long = 0L

        fun ensureWakeServiceRunning(context: Context, forceNow: Boolean = false) {
            val now = System.currentTimeMillis()
            if (!forceNow && now - lastReviveAttemptMs < 12000L) return
            if (WakeWordService.isServiceRunning.value) return

            val prefs = context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
            if (!prefs.getBoolean("wake_mic_enabled", true)) return

            val micGranted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!micGranted) return

            lastReviveAttemptMs = now
            try {
                val wakeIntent = Intent(context.applicationContext, WakeWordService::class.java).apply {
                    putExtra("quiet_restart", true)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.applicationContext.startForegroundService(wakeIntent)
                } else {
                    context.applicationContext.startService(wakeIntent)
                }
            } catch (e: Exception) {
                Log.w("AccessibilityControl", "Wake service revive skipped: ${e.message}")
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val refreshRunnable = Runnable {
        try {
            captureScreenSnapshot(allowPassThroughRetry = false)
        } catch (_: Exception) {
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        _instance.value = this
        ensureWakeServiceRunning(applicationContext, forceNow = true)
        scheduleSnapshotRefresh(delayMs = 200L)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        mainHandler.removeCallbacks(refreshRunnable)
        _instance.value = null
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!WakeWordService.isServiceRunning.value) {
            ensureWakeServiceRunning(applicationContext)
        }
        val type = event?.eventType ?: return
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
            type == AccessibilityEvent.TYPE_VIEW_SCROLLED ||
            type == AccessibilityEvent.TYPE_VIEW_FOCUSED
        ) {
            val delay = if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) 120L else 220L
            scheduleSnapshotRefresh(delay)
        }
    }

    private fun scheduleSnapshotRefresh(delayMs: Long) {
        mainHandler.removeCallbacks(refreshRunnable)
        mainHandler.postDelayed(refreshRunnable, delayMs)
    }

    override fun onInterrupt() {
        // Required, nothing to do here usually
    }

    // ==========================================
    // REAL-TIME SCREEN AWARENESS (JSON TREE)
    // ==========================================

    private fun resolveAppWindowRoot(preferNonSutraApp: Boolean = true): AccessibilityNodeInfo? {
        val activeRoot = rootInActiveWindow
        if (!preferNonSutraApp) {
            return activeRoot
        }
        val activePkg = activeRoot?.packageName?.toString()
        if (activeRoot != null &&
            activePkg != "com.neuralai.agent" &&
            activePkg != "com.android.systemui"
        ) {
            return activeRoot
        }
        try {
            val appWin = windows
                ?.filter {
                    it.type == AccessibilityWindowInfo.TYPE_APPLICATION &&
                        it.root?.packageName?.toString() !in setOf(
                            "com.neuralai.agent",
                            "com.android.systemui",
                            "com.oplus.appplatform",
                            "com.coloros.smartsidebar",
                            null
                        )
                }
                ?.maxByOrNull { it.layer }
            val rootWin = appWin?.root
            if (rootWin != null) return rootWin
        } catch (_: Exception) {
        }
        return activeRoot
    }

    @Suppress("DEPRECATION")
    private fun getRealScreenSize(): Pair<Int, Int> {
        try {
            val wm = getSystemService(Context.WINDOW_SERVICE) as? android.view.WindowManager
            if (wm != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val b = wm.maximumWindowMetrics.bounds
                    if (b.width() > 0 && b.height() > 0) {
                        return b.width().coerceAtLeast(720) to b.height().coerceAtLeast(1280)
                    }
                } else {
                    val dmReal = android.util.DisplayMetrics()
                    wm.defaultDisplay?.getRealMetrics(dmReal)
                    if (dmReal.widthPixels > 0 && dmReal.heightPixels > 0) {
                        return dmReal.widthPixels.coerceAtLeast(720) to dmReal.heightPixels.coerceAtLeast(1280)
                    }
                }
            }
        } catch (_: Exception) {
        }
        val dm = resources.displayMetrics
        return dm.widthPixels.coerceAtLeast(720) to dm.heightPixels.coerceAtLeast(1280)
    }

    /**
     * Captures a live TalkBack-style Accessibility JSON snapshot of the active screen and publishes it
     * to [ScreenContextStore].
     */
    fun captureScreenSnapshot(allowPassThroughRetry: Boolean = true): ScreenSnapshot? {
        var root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return null
        var pkg = root.packageName?.toString()?.ifBlank { "unknown" } ?: "unknown"
        val (appDisplay, normalizedKey) = ScreenActionMatcher.resolveAppNames(applicationContext, pkg)

        val (screenW, screenH) = getRealScreenSize()

        val elements = mutableListOf<ScreenElement>()
        val scrollableFlag = booleanArrayOf(false)
        val focusedInputFlag = booleanArrayOf(false)
        val visited = mutableSetOf<Int>()

        collectScreenElements(
            node = root,
            screenW = screenW,
            screenH = screenH,
            elements = elements,
            scrollableFlag = scrollableFlag,
            focusedInputFlag = focusedInputFlag,
            insideCollectedClickable = false,
            requireVisible = true,
            depth = 0
        )

        // When our fullscreen touchable rainbow overlay is attached, Android marks underlying app
        // nodes as isVisibleToUser=false. Briefly pass touch through overlay to refresh real visibility,
        // and fall back to geometry-bounded collection if still empty.
        if (elements.isEmpty() && allowPassThroughRetry && SutraOverlayTouchBridge.isOverlayVisible()) {
            SutraOverlayTouchBridge.beginGestureWindow(autoRestoreMs = 650L)
            try { Thread.sleep(100L) } catch (_: Exception) {}
            root = resolveAppWindowRoot(preferNonSutraApp = true) ?: root
            pkg = root.packageName?.toString()?.ifBlank { "unknown" } ?: "unknown"
            collectScreenElements(
                node = root,
                screenW = screenW,
                screenH = screenH,
                elements = elements,
                scrollableFlag = scrollableFlag,
                focusedInputFlag = focusedInputFlag,
                insideCollectedClickable = false,
                requireVisible = true,
                depth = 0
            )
            SutraOverlayTouchBridge.endGestureWindow(delayMs = 40L)
        }

        if (elements.isEmpty() && SutraOverlayTouchBridge.isOverlayVisible()) {
            collectScreenElements(
                node = root,
                screenW = screenW,
                screenH = screenH,
                elements = elements,
                scrollableFlag = scrollableFlag,
                focusedInputFlag = focusedInputFlag,
                insideCollectedClickable = false,
                requireVisible = false,
                depth = 0
            )
        }

        val deduped = elements.mapNotNull { el ->
            val sig = (el.label.hashCode() * 31) + (el.bounds.left / 8) * 17 + (el.bounds.top / 8)
            if (!visited.add(sig) && el.role == "text") null else el
        }
        val navAndSearch = deduped.filter {
            it.role in setOf("tab", "search_button", "search_input", "switch") ||
                it.region == "bottom_nav" ||
                it.region == "top_bar"
        }
        val body = deduped
            .filter { it !in navAndSearch }
            .sortedWith(compareBy<ScreenElement> { it.bounds.top / 48 }.thenBy { it.bounds.left })

        val ordered = (navAndSearch + body)
            .sortedWith(compareBy<ScreenElement> { it.bounds.top / 48 }.thenBy { it.bounds.left })
            .take(95)
            .mapIndexed { idx, el -> el.copy(id = idx) }

        val snapshot = ScreenSnapshot(
            packageName = pkg,
            appName = appDisplay,
            normalizedAppKey = normalizedKey,
            screenWidth = screenW,
            screenHeight = screenH,
            timestampMs = System.currentTimeMillis(),
            hasFocusedInput = focusedInputFlag[0],
            scrollable = scrollableFlag[0],
            elements = ordered
        )
        ScreenContextStore.update(snapshot)
        Log.d("AccessibilityControl", "Snapshot pkg=$pkg app=$appDisplay elements=${ordered.size}")
        return snapshot
    }

    private fun collectScreenElements(
        node: AccessibilityNodeInfo,
        screenW: Int,
        screenH: Int,
        elements: MutableList<ScreenElement>,
        scrollableFlag: BooleanArray,
        focusedInputFlag: BooleanArray,
        insideCollectedClickable: Boolean,
        requireVisible: Boolean,
        depth: Int
    ) {
        if (depth > 30 || elements.size >= 220) return
        if (requireVisible && !node.isVisibleToUser) return

        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (bounds.width() <= 0 || bounds.height() <= 0 ||
            bounds.right <= 0 || bounds.bottom <= 0 ||
            bounds.left >= screenW || bounds.top >= screenH
        ) {
            return
        }

        if (node.isScrollable) scrollableFlag[0] = true
        if (node.isEditable && node.isFocused) focusedInputFlag[0] = true

        val resId = node.viewIdResourceName?.substringAfterLast("/") ?: ""
        val cls = node.className?.toString() ?: ""
        val ownText = node.text?.toString()?.trim() ?: ""
        val ownDesc = node.contentDescription?.toString()?.trim() ?: ""
        val ownHint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            node.hintText?.toString()?.trim() ?: ""
        } else {
            ""
        }

        val isSwitch = cls.contains("Switch", ignoreCase = true) || cls.contains("ToggleButton", ignoreCase = true)
        val isCheckbox = cls.contains("CheckBox", ignoreCase = true) || cls.contains("RadioButton", ignoreCase = true)
        val isSlider = cls.contains("SeekBar", ignoreCase = true)
        val isDropdown = cls.contains("Spinner", ignoreCase = true)
        val isEditable = node.isEditable
        val isClickable = node.isClickable && !node.isScrollable

        val rawLabel = when {
            ownDesc.isNotBlank() && ownText.isNotBlank() && !ownDesc.contains(ownText, ignoreCase = true) ->
                "$ownText - $ownDesc"
            ownText.isNotBlank() -> ownText
            ownDesc.isNotBlank() -> ownDesc
            ownHint.isNotBlank() -> ownHint
            isClickable || isEditable || isSwitch || isCheckbox || isSlider || isDropdown -> {
                gatherChildText(node, 110, requireVisible).ifBlank {
                    if (isSwitch || isCheckbox || isEditable) gatherSiblingRowLabel(node, 90, requireVisible) else ""
                }
            }
            else -> ""
        }.replace(Regex("\\s+"), " ").trim().take(120)

        val lowerAll = "${rawLabel.lowercase()} ${resId.lowercase()}"
        val isSponsored = lowerAll.contains("sponsored") ||
            lowerAll.contains("advertisement") ||
            lowerAll.startsWith("ad ·")

        val cy = bounds.centerY()
        val region = when {
            cy < screenH * 0.14f -> "top_bar"
            bounds.top >= screenH * 0.87f -> "bottom_nav"
            cy < screenH * 0.42f -> "upper"
            cy < screenH * 0.72f -> "middle"
            else -> "lower"
        }

        val role = when {
            isEditable && (lowerAll.contains("search") || lowerAll.contains("url_bar") || lowerAll.contains("address")) -> "search_input"
            isEditable -> "input"
            isSwitch -> "switch"
            isCheckbox -> "checkbox"
            isSlider -> "slider"
            isDropdown -> "dropdown"
            isClickable && (lowerAll.contains("search") || lowerAll.contains("url_bar")) && bounds.width() < screenW * 0.85f -> "search_button"
            isClickable && (cls.contains("Tab", ignoreCase = true) ||
                (bounds.top >= screenH * 0.87f && bounds.width() < screenW * 0.45f) ||
                (bounds.top <= screenH * 0.19f && bounds.height() <= screenH * 0.08f && bounds.width() < screenW * 0.45f)) -> "tab"
            isClickable && bounds.width() >= screenW * 0.34f && bounds.height() >= screenH * 0.065f -> "card"
            isClickable -> "button"
            else -> "text"
        }

        val shouldEmit = when {
            isEditable || isSwitch || isCheckbox || isSlider || isDropdown -> true
            isClickable && (rawLabel.isNotBlank() || resId.isNotBlank() || role == "card") -> true
            !insideCollectedClickable && role == "text" && rawLabel.isNotBlank() && rawLabel.length >= 2 -> true
            else -> false
        }

        if (shouldEmit) {
            val checkedState = if (node.isCheckable || isSwitch || isCheckbox) node.isChecked else null
            elements.add(
                ScreenElement(
                    id = elements.size,
                    role = role,
                    label = rawLabel,
                    resourceId = resId,
                    region = region,
                    bounds = bounds,
                    clickable = isClickable || isSwitch || isCheckbox || isDropdown,
                    editable = isEditable,
                    scrollable = false,
                    checked = checkedState,
                    selected = node.isSelected,
                    sponsored = isSponsored
                )
            )
        }

        val passCollected = insideCollectedClickable || (isClickable && rawLabel.isNotBlank())
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { child ->
                collectScreenElements(
                    node = child,
                    screenW = screenW,
                    screenH = screenH,
                    elements = elements,
                    scrollableFlag = scrollableFlag,
                    focusedInputFlag = focusedInputFlag,
                    insideCollectedClickable = passCollected,
                    requireVisible = requireVisible,
                    depth = depth + 1
                )
            }
        }
    }

    private fun gatherSiblingRowLabel(
        node: AccessibilityNodeInfo,
        maxChars: Int,
        requireVisible: Boolean = true
    ): String {
        val parent = node.parent ?: return ""
        return gatherChildText(parent, maxChars, requireVisible)
    }

    private fun gatherChildText(
        node: AccessibilityNodeInfo,
        maxChars: Int,
        requireVisible: Boolean = true
    ): String {
        val sb = StringBuilder()
        fun walk(cur: AccessibilityNodeInfo, depth: Int) {
            if (depth > 8 || sb.length >= maxChars) return
            if (requireVisible && !cur.isVisibleToUser) return
            val t = cur.text?.toString()?.trim()
            val d = cur.contentDescription?.toString()?.trim()
            val chosen = when {
                !t.isNullOrBlank() -> t
                !d.isNullOrBlank() -> d
                else -> null
            }
            if (!chosen.isNullOrBlank()) {
                val curStr = sb.toString()
                if (!curStr.contains(chosen, ignoreCase = true)) {
                    if (sb.isNotEmpty()) sb.append(" ")
                    sb.append(chosen)
                }
            }
            for (i in 0 until cur.childCount) {
                if (sb.length >= maxChars) break
                cur.getChild(i)?.let { walk(it, depth + 1) }
            }
        }
        for (i in 0 until node.childCount) {
            if (sb.length >= maxChars) break
            node.getChild(i)?.let { walk(it, 1) }
        }
        return sb.toString().take(maxChars).trim()
    }

    /**
     * Executes an action ("click", "long_click", "type") on an element previously described in [ScreenSnapshot].
     */
    fun performActionOnElement(
        element: ScreenElement,
        action: String,
        text: String? = null,
        submitIme: Boolean = true
    ): Boolean {
        if (element.role == "ocr_text") {
            return if (action.equals("click", ignoreCase = true)) {
                tapCoordinates(element.centerX, element.centerY)
            } else {
                false
            }
        }
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val matchedNode = findMatchingLiveNode(root, element)

        return when (action.lowercase()) {
            "type" -> {
                val target = when {
                    matchedNode?.isEditable == true -> matchedNode
                    matchedNode != null -> {
                        val childEdit = findHintedEditableNode(matchedNode, null, requireVisible = false)
                        if (childEdit != null) childEdit
                        else {
                            if (matchedNode.isClickable) matchedNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                            findEditableNode(root, element.label.ifBlank { null })
                        }
                    }
                    else -> findEditableNode(root, element.label.ifBlank { null })
                }
                if (target != null) {
                    if (!target.isFocused) {
                        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                    }
                    val args = Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text ?: "")
                    }
                    val typed = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    if (submitIme && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                    }
                    typed
                } else {
                    false
                }
            }
            "long_click" -> {
                var target = matchedNode
                while (target != null && !target.isLongClickable) {
                    target = target.parent
                }
                if (target?.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK) == true) {
                    true
                } else {
                    swipe(element.centerX, element.centerY, element.centerX, element.centerY, duration = 650L)
                }
            }
            else -> {
                if (matchedNode != null) {
                    var target: AccessibilityNodeInfo? = matchedNode
                    while (target != null && !target.isClickable) {
                        target = target.parent
                    }
                    if (target?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
                        return true
                    }
                }
                val (_, realH) = getRealScreenSize()
                val tapY = if (element.region == "bottom_nav" && element.bounds.height() <= 16) {
                    (element.bounds.top + 36).coerceAtMost(realH - 56).toFloat()
                } else {
                    element.centerY
                }
                tapCoordinates(element.centerX, tapY)
            }
        }
    }

    fun tapNormalized(xFraction: Float, yFraction: Float): Boolean {
        val (realW, realH) = getRealScreenSize()
        val x = (xFraction.coerceIn(0.02f, 0.98f) * realW)
        val y = (yFraction.coerceIn(0.02f, 0.98f) * realH)
        return tapCoordinates(x, y)
    }

    private fun findMatchingLiveNode(root: AccessibilityNodeInfo, target: ScreenElement): AccessibilityNodeInfo? {
        val bounds = Rect()

        fun search(requireVisible: Boolean): AccessibilityNodeInfo? {
            var fallbackByBounds: AccessibilityNodeInfo? = null
            fun walk(node: AccessibilityNodeInfo, depth: Int): AccessibilityNodeInfo? {
                if (depth > 30 || (requireVisible && !node.isVisibleToUser)) return null
                node.getBoundsInScreen(bounds)
                val boundsMatch = kotlin.math.abs(bounds.left - target.bounds.left) <= 22 &&
                    kotlin.math.abs(bounds.top - target.bounds.top) <= 22 &&
                    kotlin.math.abs(bounds.width() - target.bounds.width()) <= 32 &&
                    kotlin.math.abs(bounds.height() - target.bounds.height()) <= 32

                if (boundsMatch) {
                    val res = node.viewIdResourceName?.substringAfterLast("/") ?: ""
                    val ownText = node.text?.toString()?.trim() ?: ""
                    val ownDesc = node.contentDescription?.toString()?.trim() ?: ""
                    if (target.resourceId.isNotBlank() && res == target.resourceId) {
                        return node
                    }
                    if (target.label.isNotBlank() &&
                        (target.label.contains(ownText, ignoreCase = true) && ownText.isNotBlank() ||
                            target.label.contains(ownDesc, ignoreCase = true) && ownDesc.isNotBlank())
                    ) {
                        return node
                    }
                    if (fallbackByBounds == null && (node.isClickable || node.isEditable)) {
                        fallbackByBounds = node
                    }
                }

                for (i in 0 until node.childCount) {
                    node.getChild(i)?.let { child ->
                        val found = walk(child, depth + 1)
                        if (found != null) return found
                    }
                }
                return null
            }
            return walk(root, 0) ?: fallbackByBounds
        }

        return search(requireVisible = true)
            ?: if (SutraOverlayTouchBridge.isOverlayVisible()) search(requireVisible = false) else null
    }

    // ==========================================
    // SCREEN READING capabilities
    // ==========================================

    fun getScreenContent(): List<UIElement> {
        val root = rootInActiveWindow ?: return emptyList()
        val elements = mutableListOf<UIElement>()
        traverseTree(root, elements)
        return elements.filter { it.text != null || it.description != null || it.isClickable }
    }

    private fun traverseTree(node: AccessibilityNodeInfo, elements: MutableList<UIElement>) {
        if (node.text != null || node.contentDescription != null || node.isClickable) {
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            elements.add(
                UIElement(
                    text = node.text?.toString(),
                    description = node.contentDescription?.toString(),
                    className = node.className?.toString(),
                    bounds = bounds,
                    isClickable = node.isClickable,
                    resourceId = node.viewIdResourceName
                )
            )
        }

        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { child ->
                traverseTree(child, elements)
            }
        }
    }

    private fun findNodeByText(root: AccessibilityNodeInfo, targetText: String, ignoreCase: Boolean = true): AccessibilityNodeInfo? {
        val textStr = root.text?.toString() ?: ""
        val descStr = root.contentDescription?.toString() ?: ""
        
        if (textStr.equals(targetText, ignoreCase) || descStr.equals(targetText, ignoreCase)) {
            return root
        }

        for (i in 0 until root.childCount) {
            root.getChild(i)?.let { child ->
                val found = findNodeByText(child, targetText, ignoreCase)
                if (found != null) return found
            }
        }
        return null
    }

    private fun findNodeContainingText(
        root: AccessibilityNodeInfo,
        needle: String,
        requireVisible: Boolean = !SutraOverlayTouchBridge.isOverlayVisible()
    ): AccessibilityNodeInfo? {
        if (requireVisible && !root.isVisibleToUser) return null
        val textStr = root.text?.toString() ?: ""
        val descStr = root.contentDescription?.toString() ?: ""
        if (textStr.contains(needle, ignoreCase = true) || descStr.contains(needle, ignoreCase = true)) {
            return root
        }
        for (i in 0 until root.childCount) {
            root.getChild(i)?.let { child ->
                val found = findNodeContainingText(child, needle, requireVisible)
                if (found != null) return found
            }
        }
        return null
    }

    // ==========================================
    // GESTURE & ACTION capabilities
    // ==========================================

    fun tapElement(text: String): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val node = findNodeByText(root, text) ?: return false

        // Find the node, but if it's not clickable itself, search upwards for a clickable parent
        var targetNode: AccessibilityNodeInfo? = node
        while (targetNode != null && !targetNode.isClickable) {
            targetNode = targetNode.parent
        }

        if (targetNode?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
            return true
        }
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (!bounds.isEmpty && bounds.centerX() > 0 && bounds.centerY() > 0) {
            return tapCoordinates(bounds.exactCenterX(), bounds.exactCenterY())
        }
        return false
    }

    fun tapElementContains(text: String): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val node = findNodeContainingText(root, text) ?: return false

        var targetNode: AccessibilityNodeInfo? = node
        while (targetNode != null && !targetNode.isClickable) {
            targetNode = targetNode.parent
        }
        if (targetNode?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
            return true
        }
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (!bounds.isEmpty && bounds.centerX() > 0 && bounds.centerY() > 0) {
            return tapCoordinates(bounds.exactCenterX(), bounds.exactCenterY())
        }
        return false
    }

    fun tapElementById(resourceId: String): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val matches = root.findAccessibilityNodeInfosByViewId(resourceId) ?: return false
        val allowOccluded = SutraOverlayTouchBridge.isOverlayVisible()
        for (node in matches) {
            if (!allowOccluded && !node.isVisibleToUser) continue
            var target: AccessibilityNodeInfo? = node
            while (target != null && !target.isClickable) {
                target = target.parent
            }
            if (target?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
                return true
            }
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            if (!bounds.isEmpty && bounds.centerX() > 0 && bounds.centerY() > 0) {
                if (tapCoordinates(bounds.exactCenterX(), bounds.exactCenterY())) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Taps a non-editable list row / contact item matching [name] below the top search bar.
     */
    fun tapListItem(name: String): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val (_, screenH) = getRealScreenSize()
        val minTop = (screenH * 0.13f).toInt()
        val requireVisible = !SutraOverlayTouchBridge.isOverlayVisible()
        val match = findClickableTextRow(root, name, minTop, requireVisible) ?: return false

        var target: AccessibilityNodeInfo? = match
        while (target != null && !target.isClickable) {
            target = target.parent
        }
        if (target?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
            return true
        }
        val bounds = Rect()
        match.getBoundsInScreen(bounds)
        if (!bounds.isEmpty && bounds.centerX() > 0 && bounds.centerY() > 0) {
            return tapCoordinates(bounds.exactCenterX(), bounds.exactCenterY())
        }
        return false
    }

    private fun findClickableTextRow(
        node: AccessibilityNodeInfo,
        needle: String,
        minTop: Int,
        requireVisible: Boolean = true
    ): AccessibilityNodeInfo? {
        if (requireVisible && !node.isVisibleToUser) return null
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (!node.isEditable && bounds.top >= minTop) {
            val textStr = node.text?.toString() ?: ""
            val descStr = node.contentDescription?.toString() ?: ""
            if (textStr.contains(needle, ignoreCase = true) || descStr.contains(needle, ignoreCase = true)) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { child ->
                val found = findClickableTextRow(child, needle, minTop, requireVisible)
                if (found != null) return found
            }
        }
        return null
    }

    /**
     * Taps the N-th search result / video / track card visible below the top search toolbar.
     */
    fun tapSearchResultAt(indexZeroBased: Int): Boolean {
        if (indexZeroBased < 0) return false
        var root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val (screenW, screenH) = getRealScreenSize()

        val candidates = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
        fun populate(targetRoot: AccessibilityNodeInfo, requireVisible: Boolean) {
            candidates.clear()
            collectSearchResultCandidates(
                node = targetRoot,
                screenW = screenW,
                screenH = screenH,
                minWidthRatio = 0.50f,
                requireVisible = requireVisible,
                out = candidates
            )
            if (candidates.isEmpty()) {
                collectSearchResultCandidates(
                    node = targetRoot,
                    screenW = screenW,
                    screenH = screenH,
                    minWidthRatio = 0.34f,
                    requireVisible = requireVisible,
                    out = candidates
                )
            }
        }

        populate(root, requireVisible = true)
        if (candidates.isEmpty() && SutraOverlayTouchBridge.isOverlayVisible()) {
            SutraOverlayTouchBridge.beginGestureWindow(autoRestoreMs = 650L)
            try { Thread.sleep(100L) } catch (_: Exception) {}
            root = resolveAppWindowRoot(preferNonSutraApp = true) ?: root
            populate(root, requireVisible = true)
            if (candidates.isEmpty()) {
                populate(root, requireVisible = false)
            }
        }

        // Browser links sit closer together vertically than full YouTube video cards
        val browserPkgs = setOf(
            "com.brave.browser", "com.android.chrome", "org.mozilla.firefox",
            "com.microsoft.emmx", "com.opera.browser", "com.sec.android.app.sbrowser"
        )
        val isBrowser = root.packageName?.toString()?.lowercase() in browserPkgs
        val sorted = candidates.sortedBy { it.second.top }
        val deduped = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
        val minVerticalGap = (screenH * if (isBrowser) 0.032f else 0.055f).toInt()
        for (item in sorted) {
            val rect = item.second
            val overlapsExisting = deduped.any { (_, existingRect) ->
                kotlin.math.abs(existingRect.top - rect.top) < minVerticalGap &&
                    kotlin.math.abs(existingRect.left - rect.left) < (screenW * 0.25f)
            }
            if (!overlapsExisting) {
                deduped.add(item)
            }
        }

        val chosen = deduped.getOrNull(indexZeroBased)
        if (chosen == null) {
            Log.w("AccessibilityControl", "tapSearchResultAt($indexZeroBased): no organic card found (candidates=${candidates.size}, deduped=${deduped.size}, pkg=${root.packageName})")
            return false
        }
        Log.i("AccessibilityControl", "tapSearchResultAt($indexZeroBased): clicking bounds=${chosen.second} desc=${chosen.first.contentDescription}")
        if (chosen.first.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return true
        }
        val rect = chosen.second
        return tapCoordinates(rect.exactCenterX(), rect.exactCenterY())
    }

    private fun collectSearchResultCandidates(
        node: AccessibilityNodeInfo,
        screenW: Int,
        screenH: Int,
        minWidthRatio: Float,
        requireVisible: Boolean,
        out: MutableList<Pair<AccessibilityNodeInfo, Rect>>
    ) {
        if (requireVisible && !node.isVisibleToUser) return

        val pkg = node.packageName?.toString()?.lowercase() ?: ""
        val isBrowser = pkg in setOf(
            "com.brave.browser", "com.android.chrome", "org.mozilla.firefox",
            "com.microsoft.emmx", "com.opera.browser", "com.sec.android.app.sbrowser"
        )
        val ownDesc = node.contentDescription?.toString()?.lowercase()?.trim() ?: ""
        val ownText = node.text?.toString()?.lowercase()?.trim() ?: ""
        val ownRes = node.viewIdResourceName?.lowercase() ?: ""
        val isBrowserChromeOrTab = isBrowser && (
            ownRes.contains("url_bar") ||
                ownRes.contains("location_bar") ||
                ownRes.contains("toolbar") ||
                ownRes.contains("tab_switcher") ||
                ownRes.contains("menu_button") ||
                ownDesc in setOf("all", "images", "videos", "news", "shopping", "forums", "short videos", "tools", "filters", "more", "home", "forward", "reload", "bookmarks", "tabs", "new tab") ||
                ownText in setOf("all", "images", "videos", "news", "shopping", "forums", "short videos", "tools", "filters", "sign in", "ai overview")
            )
        val isAdOrChrome = isBrowserChromeOrTab ||
            ownDesc == "search" ||
            ownDesc == "search youtube" ||
            ownDesc == "navigate up" ||
            ownDesc == "voice search" ||
            ownDesc.contains("description") ||
            ownDesc.contains("sponsored") ||
            ownDesc.contains("advertisement") ||
            ownRes.contains("watch_player") ||
            ownRes.contains("player_view") ||
            ownRes.contains("description") ||
            ownText.startsWith("sponsored")

        // Skip entire Sponsored / toolbar subtrees so inner CTA children aren't picked up.
        if (isAdOrChrome) return

        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        val minTop = (screenH * if (isBrowser) 0.14f else 0.08f).toInt()
        val maxCenterY = (screenH * 0.94f).toInt()
        val effectiveWidthRatio = if (isBrowser) minOf(minWidthRatio, 0.25f) else minWidthRatio
        val minW = (screenW * effectiveWidthRatio).toInt()
        val minH = (screenH * if (isBrowser) 0.022f else 0.06f).toInt()
        val maxH = (screenH * 0.78f).toInt()

        val labelLen = maxOf(ownDesc.length, ownText.length)
        val hasReadableLinkOrChildren = !isBrowser || labelLen >= 6 || node.childCount > 0

        if (node.isClickable && !node.isScrollable && !node.isEditable &&
            hasReadableLinkOrChildren &&
            bounds.width() > 0 && bounds.height() > 0 &&
            bounds.top >= minTop &&
            bounds.bottom <= screenH + 40 &&
            bounds.centerY() in minTop..maxCenterY &&
            bounds.width() >= minW &&
            bounds.height() in minH..maxH
        ) {
            out.add(node to bounds)
        }

        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { child ->
                collectSearchResultCandidates(child, screenW, screenH, minWidthRatio, requireVisible, out)
            }
        }
    }

    /**
     * Reads the current browser address bar URL (if viewing Brave, Chrome, Firefox, Edge, etc.).
     */
    fun extractBrowserUrl(): String? {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return null
        val (_, screenH) = getRealScreenSize()
        val topBandMaxY = (screenH * 0.22f).toInt()

        fun scanUrlNode(node: AccessibilityNodeInfo): String? {
            val res = node.viewIdResourceName?.lowercase() ?: ""
            val isAddressBar = res.contains("url_bar") ||
                res.contains("location_bar") ||
                res.contains("omnibox") ||
                res.contains("url_view") ||
                res.contains("search_box_text")

            val txt = node.text?.toString()?.trim() ?: ""
            if (isAddressBar && txt.isNotBlank() && txt.length >= 4 && !txt.contains("search or type", ignoreCase = true)) {
                return normalizeExtractedUrl(txt)
            }

            if (node.isEditable && txt.contains(".") && !txt.contains(" ")) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                if (rect.top <= topBandMaxY) {
                    return normalizeExtractedUrl(txt)
                }
            }

            if (txt.startsWith("http://", ignoreCase = true) || txt.startsWith("https://", ignoreCase = true)) {
                return normalizeExtractedUrl(txt)
            }

            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { child ->
                    val found = scanUrlNode(child)
                    if (found != null) return found
                }
            }
            return null
        }

        return scanUrlNode(root)
    }

    private fun normalizeExtractedUrl(raw: String): String? {
        val cleaned = raw.trim().substringBefore(" ")
        if (cleaned.length < 4 || !cleaned.contains('.')) return null
        return if (cleaned.startsWith("http://", ignoreCase = true) || cleaned.startsWith("https://", ignoreCase = true)) {
            cleaned
        } else {
            "https://$cleaned"
        }
    }

    /**
     * Collects clean readable text lines from the foreground app content (excluding browser toolbar chrome).
     */
    fun collectVisibleTextBlocks(): List<String> {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return emptyList()
        val (_, screenH) = getRealScreenSize()
        val topCutoff = (screenH * 0.12f).toInt()
        val blocks = LinkedHashSet<String>()

        fun walk(node: AccessibilityNodeInfo) {
            val res = node.viewIdResourceName?.lowercase() ?: ""
            if (res.contains("url_bar") || res.contains("location_bar") || res.contains("toolbar") ||
                res.contains("tab_switcher") || res.contains("menu_button") || res.contains("navigation_bar")
            ) {
                return
            }
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            if (bounds.bottom >= topCutoff) {
                val txt = node.text?.toString()?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
                val candidate = if (txt.length >= desc.length) txt else desc
                if (candidate.length >= 12 && !node.isEditable) {
                    blocks.add(candidate)
                }
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { walk(it) }
            }
        }

        walk(root)
        return blocks.toList()
    }

    fun longClickElement(text: String): Boolean {
        val root = rootInActiveWindow ?: return false
        val node = findNodeByText(root, text)
        
        var targetNode = node
        while (targetNode != null && !targetNode.isLongClickable) {
            targetNode = targetNode.parent
        }
        
        return targetNode?.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK) ?: false
    }

    fun tapCoordinates(x: Float, y: Float): Boolean {
        val (realW, realH) = getRealScreenSize()
        val safeX = x.coerceIn(4f, (realW - 4).coerceAtLeast(8).toFloat())
        val safeY = y.coerceIn(4f, (realH - 4).coerceAtLeast(8).toFloat())
        val hadOverlay = SutraOverlayTouchBridge.isOverlayVisible()
        if (hadOverlay) {
            SutraOverlayTouchBridge.beginGestureWindow(autoRestoreMs = 500L)
            try { Thread.sleep(65L) } catch (_: Exception) {}
        }
        val path = Path().apply { moveTo(safeX, safeY) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 100))
            .build()
        return dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (hadOverlay) SutraOverlayTouchBridge.endGestureWindow(120L)
                }
                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (hadOverlay) SutraOverlayTouchBridge.endGestureWindow(80L)
                }
            },
            mainHandler
        )
    }

    fun swipe(startX: Float, startY: Float, endX: Float, endY: Float, duration: Long = 300): Boolean {
        val hadOverlay = SutraOverlayTouchBridge.isOverlayVisible()
        if (hadOverlay) {
            SutraOverlayTouchBridge.beginGestureWindow(autoRestoreMs = duration + 450L)
            try { Thread.sleep(65L) } catch (_: Exception) {}
        }
        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
            .build()
        return dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (hadOverlay) SutraOverlayTouchBridge.endGestureWindow(120L)
                }
                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (hadOverlay) SutraOverlayTouchBridge.endGestureWindow(80L)
                }
            },
            mainHandler
        )
    }

    fun typeText(text: String): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        
        return focused?.let {
            val args = Bundle().apply { 
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) 
            }
            it.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        } ?: false
    }

    fun scrollDown(): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val scrollable = findScrollableNode(root)
        return scrollable?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) ?: false
    }

    fun scrollUp(): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val scrollable = findScrollableNode(root)
        return scrollable?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD) ?: false
    }

    private fun findScrollableNode(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (root.isScrollable) return root
        for (i in 0 until root.childCount) {
            root.getChild(i)?.let { child ->
                val found = findScrollableNode(child)
                if (found != null) return found
            }
        }
        return null
    }

    // ==========================================
    // FIND & TYPE into specific fields
    // ==========================================

    /**
     * Finds an editable text field (EditText) and types text into it.
     * Searches by hint text, content description, or nearby labels.
     */
    fun findEditableAndType(hint: String?, text: String, submitIme: Boolean = true): Boolean {
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false

        // Strategy 1: Find any focused editable (only when no specific hint conflicts or hint matches)
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (focused != null && focused.isEditable) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            val result = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (submitIme && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                focused.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            }
            return result
        }

        // Strategy 2: Find editable by scanning tree (overlay-aware)
        val editable = findEditableNode(root, hint)
        if (editable != null) {
            editable.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            editable.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            val result = editable.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (submitIme && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                editable.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            }
            return result
        }

        return false
    }

    fun pressImeEnter(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
        val root = resolveAppWindowRoot(preferNonSutraApp = true) ?: return false
        val target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }
            ?: findEditableNode(root, null)
            ?: return false
        return target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }

    private fun findEditableNode(root: AccessibilityNodeInfo, hint: String?): AccessibilityNodeInfo? {
        val requireVisible = !SutraOverlayTouchBridge.isOverlayVisible()
        if (!hint.isNullOrBlank()) {
            findHintedEditableNode(root, hint, requireVisible)?.let { return it }
            if (requireVisible) {
                findHintedEditableNode(root, hint, requireVisible = false)?.let { return it }
            }
        }
        return findHintedEditableNode(root, null, requireVisible)
            ?: if (requireVisible) findHintedEditableNode(root, null, requireVisible = false) else null
    }

    private fun findHintedEditableNode(
        node: AccessibilityNodeInfo,
        hint: String?,
        requireVisible: Boolean
    ): AccessibilityNodeInfo? {
        if (requireVisible && !node.isVisibleToUser) return null
        if (node.isEditable) {
            if (hint.isNullOrBlank()) return node
            val nodeText = node.text?.toString()?.lowercase() ?: ""
            val nodeHint = node.hintText?.toString()?.lowercase() ?: ""
            val nodeDesc = node.contentDescription?.toString()?.lowercase() ?: ""
            val nodeRes = node.viewIdResourceName?.lowercase() ?: ""
            val lowerHint = hint.lowercase()
            if (nodeText.contains(lowerHint) ||
                nodeHint.contains(lowerHint) ||
                nodeDesc.contains(lowerHint) ||
                nodeRes.contains(lowerHint)
            ) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { child ->
                val found = findHintedEditableNode(child, hint, requireVisible)
                if (found != null) return found
            }
        }
        return null
    }

    // ==========================================
    // SCREENSHOT CAPTURE
    // ==========================================

    /**
     * Takes a screenshot using the AccessibilityService API (Android 11+).
     * The result is delivered asynchronously via callback.
     */
    @Volatile
    var lastScreenshot: android.graphics.Bitmap? = null
        private set

    fun captureScreen(callback: ((android.graphics.Bitmap?) -> Unit)? = null) {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            takeScreenshot(
                android.view.Display.DEFAULT_DISPLAY,
                mainExecutor,
                object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        val hwBitmap = android.graphics.Bitmap.wrapHardwareBuffer(
                            screenshot.hardwareBuffer,
                            screenshot.colorSpace
                        )
                        val swBitmap = hwBitmap?.copy(android.graphics.Bitmap.Config.ARGB_8888, false)
                        hwBitmap?.recycle()
                        screenshot.hardwareBuffer.close()
                        lastScreenshot = swBitmap
                        callback?.invoke(swBitmap)
                    }

                    override fun onFailure(errorCode: Int) {
                        lastScreenshot = null
                        callback?.invoke(null)
                    }
                }
            )
        } else {
            callback?.invoke(null)
        }
    }

    // ==========================================
    // GLOBAL ACTIONS
    // ==========================================

    fun pressBack() = performGlobalAction(GLOBAL_ACTION_BACK)
    fun pressHome() = performGlobalAction(GLOBAL_ACTION_HOME)
    fun pressRecents() = performGlobalAction(GLOBAL_ACTION_RECENTS)
    fun openNotifications() = performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
    fun takeScreenshotGlobal() = performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT)
}
