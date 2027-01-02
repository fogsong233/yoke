package fogsong.yoke.ui.screens.surface

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.IntSize
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import org.json.JSONArray
import org.json.JSONObject

internal enum class SurfaceModifier(val label: String, val key: String) {
    CTRL("Ctrl", "Control"), ALT("Alt", "Alt"), WIN("Win", "Meta"), SHIFT("Shift", "Shift"),
}

internal enum class SurfaceNav(val action: String) {
    BACK("back"), HOME("home"), FORWARD("forward"), RELOAD("reload"), RECENTS("recents"),
}

internal data class SurfaceKey(val name: String, val label: String = name, val code: String = name)

internal const val MAX_REMOTE_TEXT = 16_384
internal const val MAX_REMOTE_URL = 8_192

internal fun remoteAddress(address: String): String {
    val value = address.trim()
    return if (value.isEmpty() || "://" in value) value else "https://$value"
}

internal class SurfaceInput(private val contains: (Offset) -> Boolean = { true }, private val submit: (JSONObject) -> Boolean) {
    fun click(at: Offset, right: Boolean = false, modifiers: Set<SurfaceModifier> = emptySet()) = contains(at) && submit(
        JSONObject().put("type", "click").point(at).put("button", if (right) "right" else "left")
            .withModifiers(modifiers),
    )

    fun down(at: Offset, button: String = "left", modifiers: Set<SurfaceModifier> = emptySet()) = contains(at) && submit(
        JSONObject().put("type", "down").point(at).put("button", button).withModifiers(modifiers),
    )

    fun up(at: Offset? = null, button: String = "left") = submit(
        JSONObject().put("type", "up").put("button", button).apply {
            if (at != null && contains(at)) point(at)
        },
    )

    fun move(at: Offset) = contains(at) && submit(JSONObject().put("type", "move").point(at))

    fun scroll(at: Offset, delta: Offset, modifiers: Set<SurfaceModifier> = emptySet()) = contains(at) && submit(
        JSONObject().put("type", "scroll").point(at)
            .put("deltaX", delta.x.toDouble().coerceIn(-32768.0, 32768.0))
            .put("deltaY", delta.y.toDouble().coerceIn(-32768.0, 32768.0))
            .withModifiers(modifiers),
    )

    fun drag(from: Offset, to: Offset, duration: Long, modifiers: Set<SurfaceModifier> = emptySet()) =
        contains(from) && contains(to) && submit(
            JSONObject().put("type", "swipe")
                .put("x1", from.x.toDouble()).put("y1", from.y.toDouble())
                .put("x2", to.x.toDouble()).put("y2", to.y.toDouble())
                .put("durationMs", duration.coerceIn(1L, 2000L))
                .withModifiers(modifiers),
        )

    fun key(key: SurfaceKey, modifiers: Set<SurfaceModifier>) = submit(
        JSONObject().put("type", "key").put("key", key.name).put("code", key.code)
            .put("modifiers", JSONArray(modifiers.map { it.key })),
    )

    fun text(value: String) = value.isNotEmpty() && value.length <= MAX_REMOTE_TEXT &&
        submit(JSONObject().put("type", "text").put("text", value))

    fun navigate(address: String): Boolean {
        val target = remoteAddress(address)
        return target.isNotEmpty() && target.length <= MAX_REMOTE_URL && submit(JSONObject().put("type", "navigate").put("url", target))
    }

    fun nav(nav: SurfaceNav) = submit(JSONObject().put("type", "nav").put("action", nav.action))

    private fun JSONObject.point(at: Offset): JSONObject = put("x", at.x.toDouble()).put("y", at.y.toDouble())

    private fun JSONObject.withModifiers(modifiers: Set<SurfaceModifier>): JSONObject =
        if (modifiers.isEmpty()) this else put("modifiers", JSONArray(modifiers.map { it.key }))
}

internal fun CenterUiState.ownsSurface(target: RemoteSurfaceInfo, epoch: Long): Boolean =
    connected && activeSurfaceHostId == target.hostId && activeSurfaceId == target.id &&
        surfaceGeometryEpoch == epoch && (target.geometryEpoch == null || target.geometryEpoch == epoch) &&
        !target.leaseId.isNullOrBlank() &&
        surfaces.any { it.hostId == target.hostId && it.id == target.id && it.available &&
            it.leaseHolder == "human" && it.leaseId == target.leaseId &&
            it.geometryEpoch == target.geometryEpoch && it.width == target.width && it.height == target.height &&
            (it.projection == null || it.projection == "active") }

// Telephoto reports the fitted, scaled and translated content, excluding the letterbox gutters.
internal data class SurfaceMapping(val bounds: Rect, val remote: IntSize) {
    fun toRemote(at: Offset, clamp: Boolean = false): Offset? {
        if (bounds.isEmpty || remote.width <= 0 || remote.height <= 0 || (!clamp && !bounds.contains(at))) return null
        val (x, y) = mapCanvasToSurfacePoint(
            at.x - bounds.left, at.y - bounds.top, bounds.width, bounds.height, remote.width, remote.height,
        )
        return Offset(x.toFloat(), y.toFloat())
    }

    fun toView(at: Offset) = Offset(
        bounds.left + at.x / remote.width * bounds.width,
        bounds.top + at.y / remote.height * bounds.height,
    )
}

internal fun mapCanvasToSurfacePoint(
    canvasX: Float,
    canvasY: Float,
    canvasWidth: Number,
    canvasHeight: Number,
    surfaceWidth: Int,
    surfaceHeight: Int,
): Pair<Double, Double> {
    if (canvasWidth.toDouble() <= 0 || canvasHeight.toDouble() <= 0 || surfaceWidth <= 0 || surfaceHeight <= 0) return 0.0 to 0.0
    val x = ((canvasX.toDouble() / canvasWidth.toDouble()) * surfaceWidth).coerceIn(0.0, (surfaceWidth - 1).coerceAtLeast(0).toDouble())
    val y = ((canvasY.toDouble() / canvasHeight.toDouble()) * surfaceHeight).coerceIn(0.0, (surfaceHeight - 1).coerceAtLeast(0).toDouble())
    return x to y
}

internal fun isNormalizedOverlay(vararg values: Float): Boolean =
    values.isNotEmpty() && values.all { it in 0f..1f }

internal fun mapOverlayCoord(value: Float, surfaceDim: Int, canvasDim: Float, normalized: Boolean): Float = when {
    normalized -> value * canvasDim
    surfaceDim > 0 -> (value / surfaceDim.toFloat()) * canvasDim
    else -> 0f
}
