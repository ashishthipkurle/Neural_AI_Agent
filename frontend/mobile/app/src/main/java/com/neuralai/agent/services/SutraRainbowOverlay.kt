package com.neuralai.agent.services

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.SweepGradient
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextPaint
import android.text.TextUtils
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import kotlin.math.max
import kotlin.math.min

enum class AssistantOverlayPhase {
    HIDDEN,
    RESPONDING,
    LISTENING,
    THINKING,
    EXECUTING,
    SPEAKING
}

enum class TaskStepState {
    PENDING,
    ACTIVE,
    DONE,
    FAILED
}

data class AssistantTaskStep(
    val id: String,
    val label: String,
    val agentName: String = "Indra",
    val state: TaskStepState = TaskStepState.PENDING
)

/**
 * Coordinates temporary touch pass-through on the full-screen rainbow overlay while
 * [AccessibilityControlService] dispatches taps or swipes, preventing the overlay from
 * intercepting its own simulated gestures and cancelling the active command.
 */
object SutraOverlayTouchBridge {
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var activeController: SutraOverlayController? = null
    @Volatile
    private var latestCardRect: Rect? = null
    private val restoreRunnable = Runnable {
        activeController?.setTouchPassThrough(false)
    }

    internal fun attach(controller: SutraOverlayController) {
        activeController = controller
    }

    internal fun detach(controller: SutraOverlayController) {
        if (activeController === controller) {
            activeController = null
            latestCardRect = null
        }
    }

    internal fun updateCardBounds(rect: RectF) {
        latestCardRect = Rect(
            rect.left.toInt(),
            rect.top.toInt(),
            rect.right.toInt(),
            rect.bottom.toInt()
        )
    }

    fun getCardBounds(): Rect? = latestCardRect

    fun isOverlayVisible(): Boolean = activeController?.isAttached == true

    fun setHiddenForCapture(hidden: Boolean) {
        activeController?.setHiddenForCapture(hidden)
    }

    fun beginGestureWindow(autoRestoreMs: Long = 450L) {
        mainHandler.removeCallbacks(restoreRunnable)
        activeController?.setTouchPassThrough(true)
        mainHandler.postDelayed(restoreRunnable, autoRestoreMs.coerceIn(150L, 1200L))
    }

    fun endGestureWindow(delayMs: Long = 120L) {
        mainHandler.removeCallbacks(restoreRunnable)
        mainHandler.postDelayed(restoreRunnable, delayMs.coerceAtLeast(0L))
    }
}

/**
 * Controls the system-wide WindowManager overlay showing Desktop Sutra's 7-color rainbow edge glow
 * and floating frosted-glass command/task card across all apps on the phone.
 */
class SutraOverlayController(
    context: Context,
    private val onDismissRequested: (() -> Unit)? = null
) {

    companion object {
        private const val TAG = "SutraOverlay"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val overlayContext: Context = run {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val dm = context.getSystemService(android.hardware.display.DisplayManager::class.java)
                val display = dm?.getDisplay(android.view.Display.DEFAULT_DISPLAY)
                if (display != null) {
                    context.createDisplayContext(display).createWindowContext(
                        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                        null
                    )
                } else {
                    context
                }
            } catch (_: Exception) {
                context
            }
        } else {
            context
        }
    }

    private val windowManager = overlayContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    private var overlayView: RainbowEdgeView? = null
    private var overlayParams: WindowManager.LayoutParams? = null

    @Volatile
    var isAttached: Boolean = false
        private set

    fun setTouchPassThrough(passThrough: Boolean) {
        mainHandler.post {
            val view = overlayView ?: return@post
            val params = overlayParams ?: return@post
            if (!isAttached) return@post
            val currentlyNotTouchable = (params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0
            if (currentlyNotTouchable == passThrough) return@post
            params.flags = if (passThrough) {
                params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            } else {
                params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            }
            try {
                windowManager?.updateViewLayout(view, params)
            } catch (_: Exception) {
            }
        }
    }

    fun setHiddenForCapture(hidden: Boolean) {
        mainHandler.post {
            val view = overlayView ?: return@post
            if (!isAttached) return@post
            val desiredVis = if (hidden) View.INVISIBLE else View.VISIBLE
            if (view.visibility != desiredVis) {
                view.visibility = desiredVis
            }
        }
    }

    fun updateState(
        phase: AssistantOverlayPhase,
        title: String = "Indra Assistant",
        commandText: String = "",
        tasks: List<AssistantTaskStep> = emptyList(),
        replyPreview: String = "",
        audioRms: Float = 0f
    ) {
        if (phase == AssistantOverlayPhase.HIDDEN) {
            hide()
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(overlayContext)) {
            Log.w(TAG, "Display over other apps permission missing; skipping system overlay.")
            return
        }

        ensureAttached()
        overlayView?.update(
            newPhase = phase,
            newTitle = title,
            newCommand = commandText,
            newTasks = tasks,
            newReply = replyPreview,
            rms = audioRms
        )
    }

    fun updateRms(audioRms: Float) {
        if (isAttached) {
            overlayView?.setRms(audioRms)
        }
    }

    fun hide() {
        val view = overlayView ?: return
        try {
            view.stopAnim()
            windowManager?.removeViewImmediate(view)
        } catch (_: Exception) {
        } finally {
            SutraOverlayTouchBridge.detach(this)
            overlayView = null
            overlayParams = null
            isAttached = false
        }
    }

    private fun ensureAttached() {
        if (overlayView != null && isAttached) return
        val wm = windowManager ?: return
        try {
            val view = RainbowEdgeView(overlayContext) {
                if (onDismissRequested != null) {
                    onDismissRequested.invoke()
                } else {
                    hide()
                }
            }
            val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }
            // Keep focus on underlying app while allowing a single tap anywhere to dismiss overlay
            val flags = (
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                    or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                    or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                )
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                layoutType,
                flags,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
            wm.addView(view, params)
            view.startAnim()
            overlayView = view
            overlayParams = params
            isAttached = true
            SutraOverlayTouchBridge.attach(this)
        } catch (e: Exception) {
            Log.w(TAG, "Unable to attach system overlay: ${e.message}")
            SutraOverlayTouchBridge.detach(this)
            overlayView = null
            overlayParams = null
            isAttached = false
        }
    }
}

internal class RainbowEdgeView(
    context: Context,
    private val onScreenTap: (() -> Unit)? = null
) : FrameLayout(context) {

    private val density = context.resources.displayMetrics.density
    private fun dp(v: Float): Float = v * density
    private fun sp(v: Float): Float = v * density * 1.0f

    // Exact 7-color rainbow palette from Desktop border.css (--ov-c1..--ov-c7)
    private val rainbowColors = intArrayOf(
        Color.parseColor("#FF9F0A"), // Amber
        Color.parseColor("#FF375F"), // Rose
        Color.parseColor("#BF5AF2"), // Violet
        Color.parseColor("#5E5CE6"), // Indigo
        Color.parseColor("#0A84FF"), // Azure
        Color.parseColor("#64D2FF"), // Sky
        Color.parseColor("#30D158"), // Emerald
        Color.parseColor("#FF9F0A")  // Loop
    )

    private var edgeShader: SweepGradient? = null
    private var orbShader: SweepGradient? = null
    private val edgeMatrix = Matrix()
    private val orbMatrix = Matrix()
    private var rotationAngle = 0f

    private var phase = AssistantOverlayPhase.HIDDEN
    private var cardTitle = "Indra Assistant"
    private var commandText = ""
    private var tasks: List<AssistantTaskStep> = emptyList()
    private var replyPreview = ""
    private var audioRms = 0f

    private val glowHazePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            maskFilter = BlurMaskFilter(dp(24f), BlurMaskFilter.Blur.NORMAL)
        }
    }
    private val glowMidPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            maskFilter = BlurMaskFilter(dp(12f), BlurMaskFilter.Blur.NORMAL)
        }
    }
    private val ringPath = Path().apply { fillType = Path.FillType.EVEN_ODD }
    private val innerHoleRect = RectF()

    // Frosted card paints matching Desktop VoiceOverlay.tsx (.ov-card)
    private val cardShadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(65, 22, 18, 60)
    }
    private val cardBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(238, 250, 250, 255)
    }
    private val cardBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(1f)
        color = Color.argb(190, 255, 255, 255)
    }
    private val orbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val orbInnerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(115, 255, 255, 255)
    }
    private val countBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(34, 94, 92, 230)
    }
    private val pgTrackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(26, 40, 30, 90)
    }
    private val pgFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val activeRowBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(185, 255, 255, 255)
    }
    private val checkRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(1.6f)
        color = Color.argb(72, 60, 50, 100)
    }
    private val spinnerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(2.4f)
        strokeCap = Paint.Cap.ROUND
        color = Color.parseColor("#5E5CE6")
    }
    private val doneCirclePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#22A04B")
    }
    private val failedCirclePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#FF375F")
    }
    private val checkTickPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(2.2f)
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = Color.WHITE
    }
    private val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(24, 30, 26, 65)
    }

    private val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#1D1B2E")
        textSize = sp(14.5f)
        isFakeBoldText = true
    }
    private val subPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#5B5775")
        textSize = sp(12f)
    }
    private val badgePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#4B49C9")
        textSize = sp(11.5f)
        isFakeBoldText = true
    }
    private val rowLabelPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#1D1B2E")
        textSize = sp(13f)
        isFakeBoldText = true
    }
    private val rowAgentPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#5B5775")
        textSize = sp(11.5f)
    }
    private val replyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#2A2842")
        textSize = sp(12f)
    }

    private val outerRect = RectF()
    private val cardRect = RectF()
    private val shadowRect = RectF()
    private val badgeRect = RectF()
    private val pgRect = RectF()
    private val pgFillRect = RectF()
    private val rowRect = RectF()
    private val spinnerRect = RectF()
    private val tickPath = Path()

    private inner class EdgeRingLayerView(
        context: Context,
        private val paint: Paint,
        private val baseInsetDp: Float,
        private val rmsMult: Float,
        private val cornerRadiusDp: Float,
        private val layerAlpha: Int,
        blurRadiusDp: Float
    ) : View(context) {
        init {
            isClickable = false
            isFocusable = false
            setLayerType(LAYER_TYPE_HARDWARE, null)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRenderEffect(
                    RenderEffect.createBlurEffect(
                        dp(blurRadiusDp),
                        dp(blurRadiusDp),
                        Shader.TileMode.CLAMP
                    )
                )
            }
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val shader = edgeShader ?: return
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return

            edgeMatrix.setRotate(rotationAngle, w / 2f, h / 2f)
            shader.setLocalMatrix(edgeMatrix)

            val outOff = dp(48f)
            val inset = dp(baseInsetDp) + audioRms * dp(rmsMult)
            ringPath.reset()
            ringPath.addRect(-outOff, -outOff, w + outOff, h + outOff, Path.Direction.CW)
            innerHoleRect.set(inset, inset, w - inset, h - inset)
            ringPath.addRoundRect(innerHoleRect, dp(cornerRadiusDp), dp(cornerRadiusDp), Path.Direction.CCW)
            paint.shader = shader
            paint.alpha = layerAlpha
            canvas.drawPath(ringPath, paint)
        }
    }

    private inner class CommandCardLayerView(context: Context) : View(context) {
        init {
            isClickable = false
            isFocusable = false
            setLayerType(LAYER_TYPE_HARDWARE, null)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return
            drawCommandCard(canvas, w, h)
        }
    }

    private val hazeLayerView = EdgeRingLayerView(
        context = context,
        paint = glowHazePaint,
        baseInsetDp = 12f,
        rmsMult = 7.5f,
        cornerRadiusDp = 42f,
        layerAlpha = 105,
        blurRadiusDp = 24f
    )
    private val midLayerView = EdgeRingLayerView(
        context = context,
        paint = glowMidPaint,
        baseInsetDp = 4.5f,
        rmsMult = 4.2f,
        cornerRadiusDp = 34f,
        layerAlpha = 215,
        blurRadiusDp = 11f
    )
    private val cardLayerView = CommandCardLayerView(context)

    private val animator = ValueAnimator.ofFloat(0f, 360f).apply {
        duration = 2800L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { anim ->
            rotationAngle = anim.animatedValue as Float
            hazeLayerView.invalidate()
            midLayerView.invalidate()
            cardLayerView.invalidate()
        }
    }

    init {
        isClickable = true
        isFocusable = false
        val match = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        addView(hazeLayerView, match)
        addView(midLayerView, match)
        addView(cardLayerView, match)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            performClick()
            onScreenTap?.invoke()
            return true
        }
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    fun startAnim() {
        if (!animator.isStarted) animator.start()
    }

    fun stopAnim() {
        animator.cancel()
    }

    fun update(
        newPhase: AssistantOverlayPhase,
        newTitle: String,
        newCommand: String,
        newTasks: List<AssistantTaskStep>,
        newReply: String,
        rms: Float
    ) {
        phase = newPhase
        cardTitle = newTitle.ifBlank { "Indra Assistant" }
        commandText = newCommand
        tasks = newTasks
        replyPreview = newReply
        audioRms = rms.coerceIn(0f, 1f)
        hazeLayerView.invalidate()
        midLayerView.invalidate()
        cardLayerView.invalidate()
    }

    fun setRms(rms: Float) {
        audioRms = rms.coerceIn(0f, 1f)
        hazeLayerView.invalidate()
        midLayerView.invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w > 0 && h > 0) {
            edgeShader = SweepGradient(w / 2f, h / 2f, rainbowColors, null)
            orbShader = SweepGradient(0f, 0f, rainbowColors, null)
        }
    }

    private fun drawCommandCard(canvas: Canvas, w: Float, h: Float) {
        val visibleTasks = tasks.takeLast(4)
        val hasReply = replyPreview.isNotBlank()

        val cardW = min(w - dp(28f), dp(460f))
        val padH = dp(16f)
        val padV = dp(14f)
        val headerH = dp(38f)
        val pgH = dp(18f) // 4dp bar + top/bottom spacing
        val rowH = dp(34f)
        val replyH = if (hasReply) dp(34f) else 0f
        val totalH = padV * 2 + headerH + pgH + (visibleTasks.size * rowH) + replyH

        val left = (w - cardW) / 2f
        val top = h - dp(68f) - totalH
        val cardRadius = dp(24f)

        shadowRect.set(left, top + dp(4f), left + cardW, top + totalH + dp(8f))
        canvas.drawRoundRect(shadowRect, cardRadius, cardRadius, cardShadowPaint)

        cardRect.set(left, top, left + cardW, top + totalH)
        SutraOverlayTouchBridge.updateCardBounds(cardRect)
        canvas.drawRoundRect(cardRect, cardRadius, cardRadius, cardBgPaint)
        canvas.drawRoundRect(cardRect, cardRadius, cardRadius, cardBorderPaint)

        // Header Row (.ov-hd)
        val orbCx = left + padH + dp(17f)
        val orbCy = top + padV + dp(18f)
        val oShader = orbShader
        if (oShader != null) {
            orbMatrix.setRotate(rotationAngle * 1.4f, 0f, 0f)
            orbMatrix.postTranslate(orbCx, orbCy)
            oShader.setLocalMatrix(orbMatrix)
            orbPaint.shader = oShader
        }
        canvas.drawCircle(orbCx, orbCy, dp(16.5f), orbPaint)
        canvas.drawCircle(orbCx, orbCy, dp(9.5f), orbInnerPaint)

        // Badge Pill on Top-Right
        val doneCount = tasks.count { it.state == TaskStepState.DONE }
        val failedCount = tasks.count { it.state == TaskStepState.FAILED }
        val totalCount = tasks.size
        val finishedCount = doneCount + failedCount
        val badgeText = when {
            phase == AssistantOverlayPhase.RESPONDING -> "Ready"
            phase == AssistantOverlayPhase.LISTENING -> "Listening"
            totalCount > 0 && finishedCount >= totalCount && failedCount > 0 -> "Failed"
            totalCount > 0 && doneCount >= totalCount && phase == AssistantOverlayPhase.SPEAKING -> "All done"
            totalCount > 0 -> "$doneCount / $totalCount"
            phase == AssistantOverlayPhase.SPEAKING -> "Responding"
            else -> "Working"
        }
        badgePaint.color = when {
            badgeText == "Failed" || failedCount > 0 -> Color.parseColor("#C62828")
            badgeText == "All done" -> Color.parseColor("#1B7F3A")
            else -> Color.parseColor("#4B49C9")
        }
        countBgPaint.color = when {
            badgeText == "Failed" || failedCount > 0 -> Color.argb(34, 211, 47, 47)
            badgeText == "All done" -> Color.argb(34, 34, 160, 75)
            else -> Color.argb(34, 94, 92, 230)
        }
        val badgeW = badgePaint.measureText(badgeText) + dp(20f)
        val badgeRight = left + cardW - padH
        val badgeLeft = badgeRight - badgeW
        badgeRect.set(badgeLeft, orbCy - dp(12f), badgeRight, orbCy + dp(12f))
        canvas.drawRoundRect(badgeRect, dp(12f), dp(12f), countBgPaint)
        val bFm = badgePaint.fontMetrics
        canvas.drawText(badgeText, badgeRect.left + dp(10f), badgeRect.centerY() - (bFm.ascent + bFm.descent) / 2f, badgePaint)

        // Title + Command Subtitle
        val textLeft = orbCx + dp(26f)
        val maxTextW = max(dp(60f), badgeLeft - textLeft - dp(10f))
        val titleEll = TextUtils.ellipsize(cardTitle, titlePaint, maxTextW, TextUtils.TruncateAt.END).toString()
        val subRaw = commandText.ifBlank {
            when (phase) {
                AssistantOverlayPhase.RESPONDING -> "At your disposal, sir..."
                AssistantOverlayPhase.LISTENING -> "Speak your command..."
                AssistantOverlayPhase.THINKING -> "Processing request..."
                AssistantOverlayPhase.EXECUTING -> "Executing command..."
                AssistantOverlayPhase.SPEAKING -> "Speaking response..."
                AssistantOverlayPhase.HIDDEN -> ""
            }
        }
        val subEll = TextUtils.ellipsize(subRaw, subPaint, maxTextW, TextUtils.TruncateAt.END).toString()
        val tFm = titlePaint.fontMetrics
        val sFm = subPaint.fontMetrics
        canvas.drawText(titleEll, textLeft, top + padV + dp(4f) - tFm.ascent, titlePaint)
        canvas.drawText(subEll, textLeft, top + padV + dp(22f) - sFm.ascent, subPaint)

        // Progress Bar (.ov-pg)
        val pgTop = top + padV + headerH + dp(7f)
        val pgLeft = left + padH
        val pgW = cardW - padH * 2
        pgRect.set(pgLeft, pgTop, pgLeft + pgW, pgTop + dp(4f))
        canvas.drawRoundRect(pgRect, dp(2f), dp(2f), pgTrackPaint)

        val ratio = when {
            phase == AssistantOverlayPhase.SPEAKING -> 1f
            totalCount > 0 -> (doneCount.toFloat() / totalCount.toFloat()).coerceIn(0.14f, 1f)
            phase == AssistantOverlayPhase.THINKING || phase == AssistantOverlayPhase.EXECUTING -> 0.55f
            else -> 0.28f
        }
        pgFillPaint.shader = LinearGradient(
            pgLeft, pgTop, pgLeft + pgW, pgTop,
            rainbowColors.copyOf(5),
            null,
            Shader.TileMode.CLAMP
        )
        pgFillRect.set(pgLeft, pgTop, pgLeft + pgW * ratio, pgTop + dp(4f))
        canvas.drawRoundRect(pgFillRect, dp(2f), dp(2f), pgFillPaint)

        // Task Checklist Rows (.ov-row)
        var y = pgTop + dp(11f)
        for (step in visibleTasks) {
            rowRect.set(pgLeft, y, pgLeft + pgW, y + rowH - dp(2f))
            if (step.state == TaskStepState.ACTIVE) {
                canvas.drawRoundRect(rowRect, dp(10f), dp(10f), activeRowBgPaint)
            }

            val iconCx = pgLeft + dp(14f)
            val iconCy = rowRect.centerY()
            val iconR = dp(9f)
            when (step.state) {
                TaskStepState.DONE -> {
                    canvas.drawCircle(iconCx, iconCy, iconR, doneCirclePaint)
                    tickPath.reset()
                    tickPath.moveTo(iconCx - dp(4f), iconCy + dp(0.2f))
                    tickPath.lineTo(iconCx - dp(1f), iconCy + dp(3.3f))
                    tickPath.lineTo(iconCx + dp(4.5f), iconCy - dp(3f))
                    canvas.drawPath(tickPath, checkTickPaint)
                }
                TaskStepState.FAILED -> {
                    canvas.drawCircle(iconCx, iconCy, iconR, failedCirclePaint)
                    tickPath.reset()
                    tickPath.moveTo(iconCx, iconCy - dp(3.8f))
                    tickPath.lineTo(iconCx, iconCy + dp(1.2f))
                    canvas.drawPath(tickPath, checkTickPaint)
                    canvas.drawCircle(iconCx, iconCy + dp(4f), dp(1.1f), checkTickPaint)
                }
                TaskStepState.ACTIVE -> {
                    canvas.drawCircle(iconCx, iconCy, iconR, checkRingPaint)
                    spinnerRect.set(iconCx - iconR, iconCy - iconR, iconCx + iconR, iconCy + iconR)
                    canvas.drawArc(spinnerRect, rotationAngle * 2f, 110f, false, spinnerPaint)
                }
                TaskStepState.PENDING -> {
                    canvas.drawCircle(iconCx, iconCy, iconR, checkRingPaint)
                }
            }

            val agentText = step.agentName.ifBlank { "Indra" }
            val agentW = rowAgentPaint.measureText(agentText)
            val labelStart = iconCx + dp(18f)
            val labelMaxW = max(dp(40f), pgLeft + pgW - agentW - labelStart - dp(16f))

            rowLabelPaint.alpha = when (step.state) {
                TaskStepState.ACTIVE, TaskStepState.DONE, TaskStepState.FAILED -> 255
                TaskStepState.PENDING -> 130
            }
            val labelEll = TextUtils.ellipsize(step.label, rowLabelPaint, labelMaxW, TextUtils.TruncateAt.END).toString()
            val lFm = rowLabelPaint.fontMetrics
            val aFm = rowAgentPaint.fontMetrics
            canvas.drawText(labelEll, labelStart, rowRect.centerY() - (lFm.ascent + lFm.descent) / 2f, rowLabelPaint)
            canvas.drawText(
                agentText,
                pgLeft + pgW - agentW - dp(8f),
                rowRect.centerY() - (aFm.ascent + aFm.descent) / 2f,
                rowAgentPaint
            )

            y += rowH
        }

        if (hasReply) {
            canvas.drawRect(pgLeft + dp(4f), y + dp(2f), pgLeft + pgW - dp(4f), y + dp(3f), dividerPaint)
            val cleanReply = replyPreview.replace('\n', ' ').trim()
            val replyEll = TextUtils.ellipsize(cleanReply, replyPaint, pgW - dp(12f), TextUtils.TruncateAt.END).toString()
            val rFm = replyPaint.fontMetrics
            canvas.drawText(replyEll, pgLeft + dp(6f), y + dp(11f) - rFm.ascent, replyPaint)
        }
    }
}
