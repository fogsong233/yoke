package com.arteam.node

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
import android.widget.Button
import androidx.compose.ui.graphics.toArgb
import java.util.concurrent.CompletableFuture
import kotlin.math.roundToInt

internal class EmergencyOverlay(private val context: Context, private val revokeLease: () -> Unit) :
    AiControlOverlayContract {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var view: Button? = null
    private var offsetX = 12
    private var offsetY = 12
    private var captureDepth = 0
    private var state = AiControlUiState()

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()

    override fun show(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        if (view != null) return true
        val button = Button(context).apply {
            contentDescription = UiText.stop_ai_control_and_screen_sharing_now
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            textSize = 15f
            isAllCaps = false
            minHeight = dp(48)
            maxWidth = dp(220)
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(18), dp(8), dp(18), dp(8))
            setTextColor(ArteamDarkColors.onError.toArgb())
            backgroundTintList = null
            background = RippleDrawable(ColorStateList.valueOf(0x22FFFFFF), GradientDrawable().apply {
                cornerRadius = dp(28).toFloat()
                setColor(ArteamDarkColors.error.toArgb())
                setStroke(dp(2), ArteamDarkColors.onError.toArgb())
            }, null)
            elevation = dp(6).toFloat()
            filterTouchesWhenObscured = true
            setOnClickListener { revokeLease() }
        }
        val params = WindowManager.LayoutParams(
            dp(188), dp(58),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.getAbsoluteGravity(Gravity.START, View.LAYOUT_DIRECTION_LTR)
            x = dp(offsetX)
            y = dp(offsetY)
        }
        return runCatching {
            windows.addView(button, params)
            view = button
            updateVisibility()
            render(state)
            true
        }.getOrDefault(false)
    }

    override fun ready(): Boolean = stopRegion() != null

    override fun stopRegion(): ScreenBounds? {
        val button = view?.takeIf { it.isAttachedToWindow && it.isShown && it.isLaidOut } ?: return null
        val location = IntArray(2).also(button::getLocationOnScreen)
        return ScreenBounds(location[0], location[1], button.width, button.height)
    }

    override fun render(state: AiControlUiState) {
        this.state = state
        val detail = if (state.phase == AiControlPhase.IDLE) state.afterTip else state.intent
        view?.text = listOfNotNull(UiText.stop_ai, detail?.take(100)).joinToString("\n")
    }

    override fun updateAnchor(offsetXDp: Int, offsetYDp: Int) {
        offsetX = offsetXDp.coerceAtLeast(0)
        offsetY = offsetYDp.coerceAtLeast(0)
        view?.let {
            val params = it.layoutParams as WindowManager.LayoutParams
            params.x = dp(offsetX)
            params.y = dp(offsetY)
            windows.updateViewLayout(it, params)
        }
    }

    private fun updateVisibility() {
        view?.visibility = if (captureDepth == 0) View.VISIBLE else View.INVISIBLE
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
        view?.let { runCatching { windows.removeViewImmediate(it) } }
        view = null
    }
}
