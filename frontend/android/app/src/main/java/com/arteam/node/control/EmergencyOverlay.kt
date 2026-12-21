package com.arteam.node.control

import com.arteam.node.core.UiText
import com.arteam.node.surface.ScreenBounds

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Choreographer
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.*

import java.util.concurrent.CompletableFuture
import kotlin.math.roundToInt

internal class EmergencyOverlay(private val context: Context, private val revokeLease: () -> Unit) :
    AiControlOverlayContract {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var capsule: LinearLayout? = null
    private var cues: ControlCueView? = null
    private var phase: TextView? = null
    private var detail: TextView? = null
    private var view: Button? = null
    private var offsetX = 12
    private var offsetY = 12
    private var captureDepth = 0
    private var state = AiControlUiState()

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()

    override fun show(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        if (view != null) return true
        val layer = ControlCueView(context)
        val panel = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_LTR
            setPadding(dp(18), dp(4), dp(4), dp(4))
            background = GradientDrawable().apply {
                cornerRadius = dp(32).toFloat()
                setColor(0xff151515.toInt())
                setStroke(dp(1), 0x55ffffff)
            }
            elevation = dp(5).toFloat()
        }
        fun label(size: Float, color: Int) = TextView(context).apply {
            textSize = size
            setTextColor(color)
            setSingleLine()
            ellipsize = android.text.TextUtils.TruncateAt.END
            includeFontPadding = false
        }
        val labels = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            phase = label(12f, 0xffcccccc.toInt()).also { addView(it) }
            detail = label(14f, -1).also { addView(it) }
            setPadding(0, 0, dp(10), 0)
        }
        panel.addView(labels, LinearLayout.LayoutParams(0, -2, 1f))
        val button = Button(context).apply {
            contentDescription = UiText.stop_ai_control_and_screen_sharing_now
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            textSize = 15f
            isAllCaps = false
            minHeight = dp(48)
            text = UiText.stop_ai
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(10), dp(8), dp(10), dp(8))
            setTextColor(-1)
            backgroundTintList = null
            background = RippleDrawable(ColorStateList.valueOf(0x22FFFFFF), GradientDrawable().apply {
                cornerRadius = dp(28).toFloat()
                setColor(0xffbf2935.toInt())
            }, null)
            elevation = dp(6).toFloat()
            filterTouchesWhenObscured = true
            setOnClickListener { revokeLease() }
        }
        panel.addView(button, dp(96), dp(48))
        val visualParams = WindowManager.LayoutParams(
            -1, -1, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT,
        ).apply {
            // Stay below Android's untrusted-touch opacity limit.
            alpha = 0.75f
            if (android.os.Build.VERSION.SDK_INT >= 30) setFitInsetsTypes(0)
        }
        val params = WindowManager.LayoutParams(
            minOf(dp(308), context.resources.displayMetrics.widthPixels - dp(24)), dp(56),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.getAbsoluteGravity(Gravity.START, View.LAYOUT_DIRECTION_LTR)
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                setFitInsetsTypes(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
                setFitInsetsIgnoringVisibility(true)
            }
            x = dp(offsetX)
            y = dp(offsetY)
        }
        return runCatching {
            if (captureDepth > 0) {
                layer.visibility = View.INVISIBLE
                panel.visibility = View.INVISIBLE
            }
            windows.addView(layer, visualParams)
            cues = layer
            windows.addView(panel, params)
            capsule = panel
            view = button
            updateVisibility()
            render(state)
            true
        }.getOrElse { hide(); false }
    }

    override fun ready(): Boolean = stopRegion() != null

    override fun stopRegion(): ScreenBounds? {
        val button = view?.takeIf { it.isAttachedToWindow && it.isShown && it.isLaidOut && it.isEnabled && it.isClickable && it.width > 0 && it.height > 0 } ?: return null
        val location = IntArray(2).also(button::getLocationOnScreen)
        return ScreenBounds(location[0], location[1], button.width, button.height)
    }

    override fun render(state: AiControlUiState) {
        this.state = state
        if (state.phase == AiControlPhase.WAITING_CONSENT && capsule == null) {
            show()
            return
        }
        phase?.text = "●  " + UiText.aiPhase(state.phase)
        val text = if (state.phase == AiControlPhase.IDLE) state.afterTip else state.intent ?: state.pending?.intent
        detail?.text = text
        detail?.visibility = if (text.isNullOrBlank()) View.GONE else View.VISIBLE
        cues?.render(state)
    }

    override fun updateAnchor(offsetXDp: Int, offsetYDp: Int) {
        offsetX = offsetXDp.coerceAtLeast(0)
        offsetY = offsetYDp.coerceAtLeast(0)
        capsule?.let {
            val params = it.layoutParams as WindowManager.LayoutParams
            params.x = dp(offsetX)
            params.y = dp(offsetY)
            windows.updateViewLayout(it, params)
        }
    }

    private fun updateVisibility() {
        val visibility = if (captureDepth == 0) View.VISIBLE else View.INVISIBLE
        capsule?.visibility = visibility
        cues?.visibility = visibility
    }

    override fun <T> withOverlayHidden(onDiscard: (T) -> Unit, capture: () -> CompletableFuture<T>): CompletableFuture<T> {
        val result = CompletableFuture<T>()
        captureDepth++
        updateVisibility()
        var source: CompletableFuture<T>? = null
        val timeout = Runnable { result.completeExceptionally(IllegalStateException("Android capture timed out")) }
        main.postDelayed(timeout, 4_000)
        result.whenComplete { _, _ ->
            fun restore() {
                main.removeCallbacks(timeout)
                source?.cancel(false)
                captureDepth--
                updateVisibility()
            }
            if (Looper.myLooper() === main.looper) restore() else main.post { restore() }
        }
        // Wait through a traversal and its presentation before asking the system for pixels.
        val frames = Choreographer.getInstance()
        frames.postFrameCallback {
            frames.postFrameCallback {
                if (!result.isDone) try {
                    source = capture().also { future ->
                        future.whenComplete { value, error ->
                            if (error != null) result.completeExceptionally(error)
                            else if (!result.complete(value)) onDiscard(value)
                        }
                    }
                } catch (error: RuntimeException) {
                    result.completeExceptionally(error)
                }
            }
        }
        return result
    }

    override fun hide() {
        listOfNotNull(capsule, cues).forEach { runCatching { windows.removeViewImmediate(it) } }
        capsule = null
        cues = null
        phase = null
        detail = null
        view = null
    }
}
