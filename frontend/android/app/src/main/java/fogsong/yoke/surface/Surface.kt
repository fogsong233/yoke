package fogsong.yoke.surface

import fogsong.yoke.control.ControlLease
import fogsong.yoke.core.integer
import fogsong.yoke.core.json
import fogsong.yoke.core.number
import fogsong.yoke.core.requiredString
import fogsong.yoke.core.string
import fogsong.yoke.runtime.stream

import org.json.JSONObject
import kotlin.math.ceil

internal const val SCREEN_ID = "android:screen"

internal enum class SurfaceTier(val wire: String, val watchFps: Double, val takeoverFps: Double, val width: Int) {
    DIRECT("direct", 3.0, 12.0, 1280),
    RELAY("relay", 1.5, 5.0, 640),
    SERVER("server", 0.0, 0.0, 640);

    companion object {
        fun parse(value: String) = entries.firstOrNull { it.wire == value }
            ?: throw IllegalArgumentException("Unknown surface tier")
    }
}

internal data class ScreenBounds(val x: Int, val y: Int, val width: Int, val height: Int) {
    fun wire() = json("x" to x, "y" to y, "w" to width, "h" to height)
    fun contains(point: ScreenPoint) =
        point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
}

internal data class ScreenPoint(val x: Float, val y: Float) {
    fun wire() = json("x" to x.toDouble(), "y" to y.toDouble())
}

internal fun screenSurface(
    hostId: String,
    size: ScreenBounds,
    available: Boolean,
    lease: ControlLease?,
    recipient: String,
    projection: String = "idle",
    stream: String? = null,
): JSONObject = json(
    "id" to SCREEN_ID, "hostId" to hostId, "kind" to "android", "title" to "Android 屏幕",
    "width" to size.width, "height" to size.height, "available" to available,
    "projection" to projection,
    "controlMode" to (lease?.permit?.holder?.wire ?: "idle"),
).apply {
    if (stream != null) put("stream", stream)
    if (lease != null && lease.permit.owner == recipient) put("lease", lease.wire())
}

internal fun remoteAgentInput(op: JSONObject): ScreenAction = when (op.requiredString("type")) {
    "activate" -> ScreenAction.parse(json("action" to "click", "nodeId" to op.requiredString("ref")), human = false)
    "fill" -> ScreenAction.parse(json("action" to "type", "nodeId" to op.requiredString("ref"),
        "text" to op.requiredString("text"), "clear" to true), human = false)
    "input" -> {
        val input = op.getJSONObject("input")
        val action = ScreenAction.parse(input, human = true)
        if (action is ScreenAction.Key)
            ScreenAction.parse(json("action" to "key", "key" to action.key), human = false)
        else action
    }
    else -> throw IllegalArgumentException("Unsupported Android operation")
}

internal sealed interface ScreenAction {
    data class Click(val nodeId: String?, val point: ScreenPoint?) : ScreenAction
    data class DoubleTap(val point: ScreenPoint) : ScreenAction
    data class LongPress(val point: ScreenPoint, val durationMs: Long) : ScreenAction
    data class Swipe(val from: ScreenPoint, val to: ScreenPoint, val durationMs: Long) : ScreenAction
    data class Drag(val from: ScreenPoint, val to: ScreenPoint, val holdMs: Long, val durationMs: Long) : ScreenAction
    data class Pinch(val center: ScreenPoint, val startSpan: Float, val endSpan: Float, val durationMs: Long) : ScreenAction
    data class Text(
        val nodeId: String?, val text: String, val point: ScreenPoint? = null,
        val clear: Boolean = false, val submit: Boolean = false,
    ) : ScreenAction
    data class Key(val key: String) : ScreenAction {
        val navigation get() = key.lowercase(java.util.Locale.ROOT) in NAVIGATION_KEYS
    }
    data class Scroll(val point: ScreenPoint, val dx: Float, val dy: Float) : ScreenAction
    data class Wait(val durationMs: Long) : ScreenAction
    data object Move : ScreenAction

    companion object {
        fun parse(input: JSONObject, human: Boolean): ScreenAction {
            val type = input.requiredString(if (human) "type" else "action")
            fun number(name: String) = requireNotNull(input.number(name)?.toFloat()?.takeIf(Float::isFinite)) {
                "Invalid $name"
            }
            fun point(x: String = "x", y: String = "y") = ScreenPoint(number(x), number(y))
            fun time(name: String = "durationMs", default: Long? = null, min: Long = 1, max: Long = 2_000): Long {
                val value = if (input.has(name)) input.integer(name) else default
                return requireNotNull(value?.takeIf { it >= 0 }) { "Invalid $name" }.coerceIn(min, max)
            }
            fun flag(name: String): Boolean = if (!input.has(name)) false else
                requireNotNull(input.opt(name) as? Boolean) { "Invalid $name" }
            val nodeId = if (!human && input.has("nodeId")) input.requiredString("nodeId") else null
            if (human) require(type in HUMAN_ACTIONS) { "Unsupported screen action" }
            return when (type) {
                "click", "tap" -> {
                    require(input.string("button") in listOf(null, "left")) { "Unsupported mouse button" }
                    if (human || type == "tap") Click(null, point())
                    else Click(requireNotNull(nodeId) { "click requires nodeId. For screen coordinates use tap." }, null)
                }
                "double_tap" -> DoubleTap(point())
                "long_press" -> LongPress(point(), time(default = 700, min = 500))
                "swipe" -> Swipe(point("x1", "y1"), point("x2", "y2"), time(default = 300))
                "drag" -> Drag(point("x1", "y1"), point("x2", "y2"),
                    time("holdMs", default = 600, min = 0), time(default = 400))
                "pinch" -> {
                    val start = number("startSpan")
                    val end = number("endSpan")
                    require(start > 0 && end > 0) { "Pinch spans must be positive" }
                    Pinch(point("cx", "cy"), start, end, time(default = 350))
                }
                "text", "type" -> Text(
                    nodeId, requireNotNull(input.string("text")?.takeIf { it.length <= 16_384 }) { "Invalid text" },
                    if (!human && nodeId == null && (input.has("x") || input.has("y"))) point() else null,
                    !human && flag("clear"), !human && flag("submit"),
                )
                "key" -> Key(input.requiredString("key").also {
                    require(human || it.lowercase(java.util.Locale.ROOT) in NAVIGATION_KEYS + EDIT_KEYS) {
                        "Unsupported Android key"
                    }
                })
                "nav" -> Key(input.requiredString("action"))
                "scroll" -> Scroll(point(), number("deltaX"), number("deltaY"))
                "wait" -> Wait(time(min = 0, max = 5_000))
                "move" -> Move
                else -> throw IllegalArgumentException("Unsupported screen action")
            }
        }

        private val NAVIGATION_KEYS = setOf(
            "home", "back", "escape", "browserback", "recents", "appswitch", "notifications", "quicksettings",
        )
        private val EDIT_KEYS = setOf("enter", "backspace", "delete")
        private val HUMAN_ACTIONS = setOf("click", "tap", "swipe", "text", "type", "key", "nav", "scroll", "move")
    }
}

internal data class ScreenFrame(
    val captureSeq: Long,
    val tier: SurfaceTier,
    val timestamp: Long,
    val width: Int,
    val height: Int,
    val data: ByteArray,
    val geometryEpoch: Long = 1L,
    val sourceWidth: Int = width,
    val sourceHeight: Int = height,
) {
    fun meta(seq: Long) = json(
        "surfaceId" to SCREEN_ID,
        "seq" to seq,
        "timestamp" to timestamp,
        "mime" to "image/jpeg",
        "width" to width,
        "height" to height,
        "tier" to tier.wire,
        "bytes" to data.size,
    )
}

internal data class TextEdit(val text: String, val caret: Int)

internal fun editText(text: String, start: Int, end: Int, input: String, deleteBackward: Boolean? = null): TextEdit {
    var left = minOf(start, end).takeIf { it in 0..text.length } ?: text.length
    var right = maxOf(start, end).takeIf { it in left..text.length } ?: left
    if (deleteBackward == true && left == right && left > 0) {
        left = text.offsetByCodePoints(left, -1)
    } else if (deleteBackward == false && left == right && right < text.length) {
        right = text.offsetByCodePoints(right, 1)
    }
    return TextEdit(text.replaceRange(left, right, input), left + input.length)
}

internal class SurfaceViewer {
    data class Watch(val tier: SurfaceTier)
    data class Delivery(val packet: JSONObject, val seq: Long, val captureSeq: Long)

    @Volatile var watch: Watch? = null
        private set
    private var lastCaptureSeq = 0L
    private var inFlight: Long? = null
    private var pending: Delivery? = null

    fun select(tier: SurfaceTier?, refresh: Boolean = false) {
        if (tier == watch?.tier && !refresh) return
        watch = tier?.let(::Watch)
        lastCaptureSeq = 0L
        clearPending()
    }

    fun clearPending() { pending = null }

    fun snapshotWatch() = watch

    fun offer(delivery: Delivery): Delivery? {
        if (delivery.captureSeq <= lastCaptureSeq) return null
        lastCaptureSeq = delivery.captureSeq
        if (inFlight != null) {
            pending = delivery
            return null
        }
        inFlight = delivery.seq
        return delivery
    }

    fun acknowledge(seq: Long): Delivery? {
        if (inFlight != seq) return null
        val next = pending
        pending = null
        inFlight = next?.seq
        return next
    }
}

internal class FramePacer {
    private val groups = mutableMapOf<SurfaceTier, Sample>()
    private val watchers = mutableMapOf<String, SurfaceTier>()
    private var human = false
    private var lastHumanInput: Long? = null

    private data class Sample(
        var time: Long? = null,
        var fingerprint: Long? = null,
        var initial: Boolean = true,
        var pending: Boolean = false,
    )

    fun watch(owner: String, tier: SurfaceTier): Boolean {
        if (watchers[owner] == tier) return false
        unwatch(owner)
        watchers[owner] = tier
        if (tier != SurfaceTier.SERVER) groups.getOrPut(tier, ::Sample).initial = true
        return true
    }

    fun refresh(tier: SurfaceTier) {
        groups[tier]?.initial = true
    }

    fun unwatch(owner: String) {
        val tier = watchers.remove(owner) ?: return
        if (tier !in watchers.values) groups.remove(tier)
    }

    fun humanControl(enabled: Boolean, now: Long) {
        if (human == enabled) return
        human = enabled
        lastHumanInput = now.takeIf { enabled }
    }

    fun humanInput(now: Long) {
        if (human) lastHumanInput = now
    }

    fun hasStreamingDemand(now: Long): Boolean =
        groups.isNotEmpty() && (streamActive(now) || groups.values.any { it.initial || it.pending })

    fun wantsCapture(now: Long, requested: Boolean) = requested || hasStreamingDemand(now)

    fun offerFrame(now: Long) {
        val active = streamActive(now)
        groups.values.forEach { if (active || it.initial) it.pending = true }
    }

    fun due(now: Long): List<SurfaceTier> = groups.filter { (tier, sample) ->
        sample.pending && nextSample(tier, sample, now) <= now
    }.keys.toList()

    fun nextFrameAt(now: Long): Long? = groups.entries.filter { it.value.pending }
        .minOfOrNull { (tier, sample) -> nextSample(tier, sample, now) }

    private fun nextSample(tier: SurfaceTier, sample: Sample, now: Long): Long {
        val fps = if (human) tier.takeoverFps else tier.watchFps
        return sample.time?.plus(ceil(1_000 / fps).toLong()) ?: now
    }

    fun sampled(tier: SurfaceTier, now: Long, fingerprint: Long): Boolean {
        val sample = groups[tier] ?: return false
        sample.time = now
        val changed = sample.initial || sample.fingerprint != fingerprint
        sample.initial = false
        sample.pending = false
        sample.fingerprint = fingerprint
        return changed
    }

    fun refresh() {
        groups.replaceAll { _, _ -> Sample() }
    }

    fun discardFrame() {
        groups.values.forEach { it.pending = false }
    }

    private fun streamActive(now: Long) =
        !human || lastHumanInput?.let { now - it < 2_000 } == true
}
