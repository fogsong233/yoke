package fogsong.yoke.ui.screens.surface

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import kotlin.math.abs

internal const val MODIFIER_TAP_THRESHOLD_MS = 230L

/**
 * Pure policy deciding when an Android viewer should automatically claim human control on entry.
 * Never steals an active AI lease, respects manual release, and honors the user's Settings switch.
 */
internal object RemoteAutoTakeoverPolicy {
    fun shouldAutoTakeover(
        enabled: Boolean,
        ready: Boolean,
        controlMode: String,
        leaseHolder: String?,
        waitingForApproval: Boolean,
        manuallyReleased: Boolean,
        alreadyAttempted: Boolean,
        visible: Boolean = true,
    ): Boolean = enabled &&
        visible &&
        ready &&
        controlMode == "idle" &&
        leaseHolder == null &&
        !waitingForApproval &&
        !manuallyReleased &&
        !alreadyAttempted
}

internal enum class TwoFingerGestureKind { UNDECIDED, PINCH_ZOOM, TWO_FINGER_SCROLL }

/**
 * Disambiguates same-direction two-finger mouse scrolling (up/down/left/right) from
 * opposing-direction pinch-to-zoom using per-finger displacement vectors:
 * - Both fingers moving in the same direction (positive dot product / parallel vectors) ->
 *   strictly [TwoFingerGestureKind.TWO_FINGER_SCROLL], never viewport pan or accidental zoom.
 * - Fingers moving in opposing/diverging/converging directions -> strictly
 *   [TwoFingerGestureKind.PINCH_ZOOM] (pure focal zoom without dragging the screen).
 */
internal fun classifyTwoFingerGesture(
    initialSpan: Float,
    currentSpan: Float,
    centroidTravel: Float,
    touchSlop: Float,
    canScroll: Boolean,
    finger1Travel: Offset = Offset.Zero,
    finger2Travel: Offset = Offset.Zero,
): TwoFingerGestureKind {
    val spanDelta = abs(currentSpan - initialSpan)
    val safeInitialSpan = initialSpan.coerceAtLeast(1f)
    val zoomChange = abs(currentSpan / safeInitialSpan - 1f)
    val threshold = (touchSlop * 0.85f).coerceAtLeast(8f)

    if (spanDelta < threshold && centroidTravel < threshold) {
        return TwoFingerGestureKind.UNDECIDED
    }

    val d1 = finger1Travel.getDistance()
    val d2 = finger2Travel.getDistance()
    if (d1 >= threshold * 0.45f && d2 >= threshold * 0.45f) {
        val dot = finger1Travel.x * finger2Travel.x + finger1Travel.y * finger2Travel.y
        val cosAngle = dot / (d1 * d2)
        // Both fingers travelling in the same direction -> always mouse scroll (never pan/zoom).
        if (cosAngle >= 0.30f && centroidTravel >= threshold) {
            return TwoFingerGestureKind.TWO_FINGER_SCROLL
        }
        // Fingers moving in opposite / diverging / converging directions -> always pinch zoom.
        if (cosAngle <= -0.15f && (spanDelta >= threshold * 0.75f || zoomChange >= 0.08f)) {
            return TwoFingerGestureKind.PINCH_ZOOM
        }
    }

    // Fallback when one finger stays anchored while the other spreads/pinches, or when vectors are omitted.
    if (centroidTravel >= threshold && spanDelta < centroidTravel * 0.55f && zoomChange < 0.20f) {
        return TwoFingerGestureKind.TWO_FINGER_SCROLL
    }
    if (spanDelta >= threshold && (zoomChange >= 0.12f || spanDelta >= centroidTravel * 0.75f)) {
        return TwoFingerGestureKind.PINCH_ZOOM
    }
    if (!canScroll && spanDelta >= threshold) {
        return TwoFingerGestureKind.PINCH_ZOOM
    }
    return TwoFingerGestureKind.UNDECIDED
}

/**
 * State machine for the left-side 3 quick modifier / mode boxes:
 * 1. Scroll mode: tap to latch/unlatch subsequent gestures as scroll, or press-and-hold while dragging.
 * 2. Right-click: press-and-hold so taps send right-click (quick tap arms a one-shot right-click).
 * 3. Ctrl: press-and-hold so clicks/scrolls/drags/keys include Control (quick tap toggles Ctrl latch).
 */
@Stable
internal class RemoteModifierState {
    var scrollHeld by mutableStateOf(false)
        private set
    var scrollLatched by mutableStateOf(false)
        private set
    var rightClickHeld by mutableStateOf(false)
        private set
    var rightClickOneShot by mutableStateOf(false)
        private set
    var ctrlHeld by mutableStateOf(false)
        private set
    var ctrlLatched by mutableStateOf(false)
        private set

    private var scrollPressDownMs = 0L
    private var scrollUsedWhileHeld = false
    private var rightPressDownMs = 0L
    private var rightUsedWhileHeld = false
    private var ctrlPressDownMs = 0L
    private var ctrlUsedWhileHeld = false

    val scrollModeActive: Boolean get() = scrollHeld || scrollLatched
    val rightClickActive: Boolean get() = rightClickHeld || rightClickOneShot
    val ctrlActive: Boolean get() = ctrlHeld || ctrlLatched

    val activeModifiers: Set<SurfaceModifier>
        get() = if (ctrlActive) setOf(SurfaceModifier.CTRL) else emptySet()

    fun onScrollPressDown(nowMs: Long) {
        scrollHeld = true
        scrollPressDownMs = nowMs
        scrollUsedWhileHeld = false
    }

    fun onScrollPressUp(nowMs: Long) {
        val wasQuickTap = !scrollUsedWhileHeld && (nowMs - scrollPressDownMs) < MODIFIER_TAP_THRESHOLD_MS
        scrollHeld = false
        if (wasQuickTap) {
            scrollLatched = !scrollLatched
        }
    }

    fun onScrollPressCancel() {
        scrollHeld = false
    }

    fun onRightClickPressDown(nowMs: Long) {
        rightClickHeld = true
        rightPressDownMs = nowMs
        rightUsedWhileHeld = false
    }

    fun onRightClickPressUp(nowMs: Long) {
        val wasQuickTap = !rightUsedWhileHeld && (nowMs - rightPressDownMs) < MODIFIER_TAP_THRESHOLD_MS
        rightClickHeld = false
        if (wasQuickTap) {
            rightClickOneShot = !rightClickOneShot
        }
    }

    fun onRightClickPressCancel() {
        rightClickHeld = false
    }

    fun onCtrlPressDown(nowMs: Long) {
        ctrlHeld = true
        ctrlPressDownMs = nowMs
        ctrlUsedWhileHeld = false
    }

    fun onCtrlPressUp(nowMs: Long) {
        val wasQuickTap = !ctrlUsedWhileHeld && (nowMs - ctrlPressDownMs) < MODIFIER_TAP_THRESHOLD_MS
        ctrlHeld = false
        if (wasQuickTap) {
            ctrlLatched = !ctrlLatched
        }
    }

    fun onCtrlPressCancel() {
        ctrlHeld = false
    }

    fun markScrollUsed() {
        if (scrollHeld) scrollUsedWhileHeld = true
    }

    /**
     * Resolves whether the current tap should send right-click and consumes one-shot right-click
     * while recording that any held modifier was actively used.
     */
    fun consumeClickRight(): Boolean {
        val right = rightClickActive
        if (rightClickHeld) rightUsedWhileHeld = true
        if (rightClickOneShot && !rightClickHeld) rightClickOneShot = false
        if (ctrlHeld) ctrlUsedWhileHeld = true
        return right
    }

    fun markCtrlUsed() {
        if (ctrlHeld) ctrlUsedWhileHeld = true
    }

    fun reset() {
        scrollHeld = false
        scrollLatched = false
        rightClickHeld = false
        rightClickOneShot = false
        ctrlHeld = false
        ctrlLatched = false
        scrollUsedWhileHeld = false
        rightUsedWhileHeld = false
        ctrlUsedWhileHeld = false
    }
}

internal enum class KeyboardTab { IME, SHORTCUTS, PC_KEYS }

internal enum class RemoteInputMode { DIRECT_TOUCH, POINTER }

internal data class TouchRipple(
    val id: Long,
    val viewPos: Offset,
    val rightClick: Boolean = false,
)
