package fogsong.yoke.control

import fogsong.yoke.surface.ScreenBounds

import android.content.Context
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Choreographer
import android.view.Gravity
import android.view.View
import android.view.WindowManager

import java.util.concurrent.CompletableFuture
import kotlin.math.roundToInt

internal class EmergencyOverlay(private val context: Context, private val revokeLease: () -> Unit) :
    AiControlOverlayContract {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var capsule: ControlPanel? = null
    private var cues: ControlCueView? = null
    private var view: View? = null
    override fun bindChat(chat: ControlChat?) { capsule?.bind(chat) }
    private var offsetX = dp(12)
    private var offsetY = dp(12)
    private var captureDepth = 0
    private var state = AiControlUiState()

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()

    override fun show(): Boolean {
        if (!Settings.canDrawOverlays(context)) return false
        if (view != null) return true
        val layer = ControlCueView(context)
        val panel = ControlPanel(context, revokeLease) { open, edit ->
            capsule?.let { root ->
                val params = root.layoutParams as WindowManager.LayoutParams
                params.width = if (open) minOf(dp(350), context.resources.displayMetrics.widthPixels - dp(24))
                    else WindowManager.LayoutParams.WRAP_CONTENT
                params.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                    (if (edit) 0 else WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
                windows.updateViewLayout(root, params)
            }
        }
        panel.moveBy = { dx, dy ->
            if (capsule === panel) {
                val current = panel.layoutParams as WindowManager.LayoutParams
                position(panel, current.x + dx, current.y + dy, remember = true)
            }
        }
        panel.addOnLayoutChangeListener { root, _, _, _, _, _, _, _, _ ->
            if (root === capsule) position(root, offsetX, offsetY, remember = false)
        }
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
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.getAbsoluteGravity(Gravity.START, View.LAYOUT_DIRECTION_LTR)
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                setFitInsetsTypes(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
                setFitInsetsIgnoringVisibility(true)
            }
            x = offsetX
            y = offsetY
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
            view = panel.stop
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

    override fun interactionRegion(): ScreenBounds? {
        val panel = capsule?.takeIf { ready() && it.isLaidOut } ?: return null
        val location = IntArray(2).also(panel::getLocationOnScreen)
        return ScreenBounds(location[0], location[1], panel.width, panel.height)
    }

    override fun render(state: AiControlUiState) {
        this.state = state
        if (state.phase == AiControlPhase.WAITING_CONSENT && capsule == null) {
            show()
            return
        }
        capsule?.render(state)
        cues?.render(state)
    }

    override fun updateAnchor(offsetXDp: Int, offsetYDp: Int) {
        offsetX = dp(offsetXDp.coerceAtLeast(0))
        offsetY = dp(offsetYDp.coerceAtLeast(0))
        capsule?.let { position(it, offsetX, offsetY, remember = false) }
    }

    // Keep the user's compact anchor when the wider conversation must shift inwards.
    private fun position(root: View, x: Int, y: Int, remember: Boolean) {
        val params = root.layoutParams as WindowManager.LayoutParams
        val display = context.resources.displayMetrics
        var width = display.widthPixels
        var height = display.heightPixels
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val metrics = windows.currentWindowMetrics
            val bars = metrics.windowInsets.getInsetsIgnoringVisibility(
                android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
            width = metrics.bounds.width() - bars.left - bars.right
            height = metrics.bounds.height() - bars.top - bars.bottom
        }
        val left = x.coerceIn(0, (width - root.width).coerceAtLeast(0))
        val top = y.coerceIn(0, (height - root.height).coerceAtLeast(0))
        if (remember) {
            offsetX = left
            offsetY = top
        }
        if (params.x != left || params.y != top) {
            params.x = left
            params.y = top
            windows.updateViewLayout(root, params)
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
        capsule?.bind(null)
        listOfNotNull(capsule, cues).forEach { runCatching { windows.removeViewImmediate(it) } }
        capsule = null
        cues = null
        view = null
    }
}
