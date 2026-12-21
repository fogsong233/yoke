package com.arteam.node.control

import com.arteam.node.surface.ScreenAction
import com.arteam.node.surface.ScreenBounds
import com.arteam.node.surface.ScreenPoint

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Handler
import java.util.concurrent.CompletableFuture

private const val DOUBLE_TAP_GAP_MS = 70L

internal data class FingerPath(val from: ScreenPoint, val to: ScreenPoint = from) {
    fun at(fraction: Float) = ScreenPoint(from.x + (to.x - from.x) * fraction, from.y + (to.y - from.y) * fraction)

    fun intersects(rect: ScreenBounds): Boolean {
        var earliest = 0f
        var latest = 1f
        fun clip(start: Float, end: Float, low: Int, high: Int): Boolean {
            val delta = end - start
            if (delta == 0f) return start >= low && start <= high
            val a = (low - start) / delta
            val b = (high - start) / delta
            earliest = maxOf(earliest, minOf(a, b))
            latest = minOf(latest, maxOf(a, b))
            return earliest <= latest
        }
        return clip(from.x, to.x, rect.x, rect.x + rect.width) &&
            clip(from.y, to.y, rect.y, rect.y + rect.height)
    }
}

internal data class AndroidGesture(
    val fingers: List<FingerPath>,
    val durationMs: Long,
    val holdMs: Long = 0,
    val doubleTap: Boolean = false,
) {
    val totalMs get() = holdMs + durationMs + (if (doubleTap) durationMs + DOUBLE_TAP_GAP_MS else 0)

    fun fraction(time: Long) = (time - holdMs).toFloat().div(durationMs).coerceIn(0f, 1f)

    companion object {
        fun tap(point: ScreenPoint, doubleTap: Boolean = false) = AndroidGesture(listOf(FingerPath(point)), 36, doubleTap = doubleTap)

        fun pinch(action: ScreenAction.Pinch): AndroidGesture {
            val (center, start, end, duration) = action
            return AndroidGesture(listOf(-0.5f, 0.5f).map { direction ->
                FingerPath(center.copy(x = center.x + direction * start), center.copy(x = center.x + direction * end))
            }, duration)
        }
    }
}

/** Continued strokes keep every finger down while rechecking access at most every 50 ms. */
internal class AndroidGestures(private val service: AccessibilityService, private val main: Handler) {
    private var running: CompletableFuture<Boolean>? = null
    private var interrupted = false

    fun interrupt() { interrupted = true }

    fun dispatch(plan: AndroidGesture, allowed: () -> Boolean): CompletableFuture<Boolean> {
        if (running != null || !allowed()) return CompletableFuture.completedFuture(false)
        val result = CompletableFuture<Boolean>()
        running = result
        interrupted = false
        result.whenComplete { _, _ -> running = null }

        fun valid() = !interrupted && allowed()
        val length = plan.holdMs + plan.durationMs
        fun step(time: Long, previous: List<GestureDescription.StrokeDescription>, repeat: Boolean) {
            val advance = valid()
            if (!advance && previous.isEmpty()) {
                result.complete(false)
                return
            }
            val duration = if (advance) minOf(length - time, 50) else 1L
            val endTime = time + duration
            val continues = advance && endTime < length
            val next = plan.fingers.mapIndexed { index, finger ->
                val from = finger.at(plan.fraction(time))
                val to = if (advance) finger.at(plan.fraction(endTime)) else from
                val path = Path().apply {
                    moveTo(from.x, from.y)
                    if (from != to) lineTo(to.x, to.y)
                }
                previous.getOrNull(index)?.continueStroke(path, 0, duration, continues)
                    ?: GestureDescription.StrokeDescription(path, 0, duration, continues)
            }
            if (advance && !valid()) {
                step(time, previous, repeat)
                return
            }
            val builder = GestureDescription.Builder()
            next.forEach(builder::addStroke)
            val accepted = service.dispatchGesture(builder.build(), object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription) {
                    when {
                        continues -> step(endTime, next, repeat)
                        advance && valid() && repeat -> main.postDelayed({ step(0, emptyList(), false) }, DOUBLE_TAP_GAP_MS)
                        else -> result.complete(advance && valid())
                    }
                }

                override fun onCancelled(gestureDescription: GestureDescription) { result.complete(false) }
            }, null)
            if (!accepted) result.complete(false)
        }
        step(0, emptyList(), plan.doubleTap)
        return result
    }
}
