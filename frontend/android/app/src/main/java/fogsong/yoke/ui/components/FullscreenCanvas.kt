package fogsong.yoke.ui.components

import android.graphics.Rect as AndroidRect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import me.saket.telephoto.zoomable.ZoomSpec
import me.saket.telephoto.zoomable.ZoomableContentLocation
import me.saket.telephoto.zoomable.ZoomableState
import me.saket.telephoto.zoomable.rememberZoomableState

@Composable
internal fun FullscreenCanvas(
    onDismiss: () -> Unit,
    adjustNothingForIme: Boolean = false,
    excludeEdgeGestures: Boolean = false,
    content: @Composable BoxScope.() -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
        ),
    ) {
        val view = LocalView.current
        DisposableEffect(view, adjustNothingForIme, excludeEdgeGestures) {
            val window = (view.parent as? DialogWindowProvider)?.window
            window?.let {
                it.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                it.setDimAmount(0f)
                it.setBackgroundDrawable(ColorDrawable(android.graphics.Color.BLACK))
                it.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    it.attributes = it.attributes.apply {
                        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    }
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    it.attributes = it.attributes.apply {
                        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    }
                }
                WindowCompat.setDecorFitsSystemWindows(it, false)
                if (adjustNothingForIme) {
                    @Suppress("DEPRECATION")
                    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                    } else {
                        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                    }
                    it.setSoftInputMode(mode)
                }
                WindowCompat.getInsetsController(it, view).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    hide(WindowInsetsCompat.Type.systemBars())
                }
            }
            val layoutListener = if (excludeEdgeGestures) {
                View.OnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
                    val w = v.width
                    val h = v.height
                    if (w > 0 && h > 0) {
                        val density = v.resources.displayMetrics.density
                        val bandHeight = (196f * density).toInt().coerceAtMost(h)
                        val top = ((h - bandHeight) / 2).coerceAtLeast(0)
                        val edge = (44f * density).toInt().coerceAtMost(w / 4)
                        ViewCompat.setSystemGestureExclusionRects(
                            v,
                            listOf(
                                AndroidRect(0, top, edge, top + bandHeight),
                                AndroidRect(w - edge, top, w, top + bandHeight),
                            ),
                        )
                    }
                }.also { view.addOnLayoutChangeListener(it) }
            } else null
            onDispose {
                if (layoutListener != null) {
                    view.removeOnLayoutChangeListener(layoutListener)
                    ViewCompat.setSystemGestureExclusionRects(view, emptyList())
                }
            }
        }
        Box(Modifier.fillMaxSize().background(Color.Black), content = content)
    }
}

@Composable
internal fun rememberCanvasZoom(content: Size): ZoomableState {
    val state = rememberZoomableState(zoomSpec = ZoomSpec(maxZoomFactor = 16f))
    val location = remember(content) { ZoomableContentLocation.scaledToFitAndCenterAligned(content) }
    state.setContentLocation(location)
    return state
}
