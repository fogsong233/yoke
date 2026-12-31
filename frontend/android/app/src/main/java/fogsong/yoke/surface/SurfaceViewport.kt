package fogsong.yoke.surface

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntSize
import fogsong.yoke.core.UiText
import org.json.JSONObject
import kotlin.math.roundToInt

internal enum class SurfaceQuality(val wire: String) {
    AUTO("auto"), ORIGINAL("original"), SHARP("sharp"), SMOOTH("smooth");

    val title get() = when (this) {
        AUTO -> UiText.remote_quality_auto
        ORIGINAL -> UiText.remote_quality_original
        SHARP -> UiText.remote_quality_sharp
        SMOOTH -> UiText.remote_quality_smooth
    }
}

internal data class ViewportRegion(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    fun wire() = JSONObject().put("left", left).put("top", top).put("right", right).put("bottom", bottom)
}

internal data class SurfaceViewport(val quality: SurfaceQuality, val width: Int, val height: Int, val region: ViewportRegion?) {
    fun wire(epoch: Long) = JSONObject().put("quality", quality.wire).put("width", width)
        .put("height", height).put("geometryEpoch", epoch).apply { region?.let { put("region", it.wire()) } }
}

internal fun surfaceViewport(bounds: Rect, viewport: IntSize, quality: SurfaceQuality, reportFit: Boolean = false): SurfaceViewport? {
    if (bounds.isEmpty || viewport.width <= 0 || viewport.height <= 0) return null
    val visible = bounds.intersect(Rect(0f, 0f, viewport.width.toFloat(), viewport.height.toFloat()))
    if (visible.isEmpty) return null
    val units = 1_000_000
    fun edge(distance: Float, extent: Float) = (distance / extent * units).roundToInt().coerceIn(0, units)
    val region = ViewportRegion(
        edge(visible.left - bounds.left, bounds.width), edge(visible.top - bounds.top, bounds.height),
        edge(visible.right - bounds.left, bounds.width), edge(visible.bottom - bounds.top, bounds.height),
    )
    if (region.left >= region.right || region.top >= region.bottom) return null
    val cropped = region != ViewportRegion(0, 0, units, units)
    if (!cropped && quality == SurfaceQuality.AUTO && !reportFit) return null
    return SurfaceViewport(quality, visible.width.roundToInt().coerceIn(1, 16384),
        visible.height.roundToInt().coerceIn(1, 16384), region.takeIf { cropped })
}

internal data class SurfaceFrameRegion(val x: Int, val y: Int, val width: Int, val height: Int) {
    fun contains(px: Float, py: Float) = px >= x && py >= y && px < x + width && py < y + height

    companion object {
        fun read(raw: JSONObject, w: Int, h: Int): SurfaceFrameRegion? {
            val x = raw.optInt("x", -1)
            val y = raw.optInt("y", -1)
            val width = raw.optInt("width")
            val height = raw.optInt("height")
            if (x < 0 || y < 0 || width <= 0 || height <= 0 || width > w - x || height > h - y) return null
            return SurfaceFrameRegion(x, y, width, height)
        }
    }
}
