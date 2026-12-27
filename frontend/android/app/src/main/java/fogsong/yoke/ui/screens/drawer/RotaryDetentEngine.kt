package fogsong.yoke.ui.screens.drawer

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.sign

/**
 * Five-slot cyclic ring of panels embedded in the workspace drawer.
 * Centered around [SESSIONS] (0):
 * - Immediate left (`-1`, index 4): [FILES]
 * - Immediate right (`+1`, index 1): [DOWNLOADS]
 * - Adjacent pairs: `CHANGES` (3) <-> `FILES` (4) <-> `SESSIONS` (0) <-> `DOWNLOADS` (1) <-> `DEVICES` (2)
 */
internal enum class DrawerMode(val index: Int, val iconName: String) {
    SESSIONS(0, "chat_bubble"),
    DOWNLOADS(1, "download"),
    DEVICES(2, "devices"),
    CHANGES(3, "changes"),
    FILES(4, "folder_open");

    companion object {
        const val SLOT_COUNT: Int = 5

        fun fromIndex(index: Int): DrawerMode =
            entries[floorMod(index, SLOT_COUNT)]
    }
}

internal fun floorMod(value: Int, mod: Int): Int {
    val r = value % mod
    return if (r < 0) r + mod else r
}

internal fun positiveMod(value: Float, mod: Float): Float {
    val r = value % mod
    return if (r < 0f) r + mod else r
}

/**
 * Shortest signed step count on a ring of [slotCount] slots, in `[-(slotCount/2), +(slotCount/2)]`.
 */
internal fun shortestCycleDelta(fromSlot: Int, toSlot: Int, slotCount: Int = DrawerMode.SLOT_COUNT): Int {
    val from = floorMod(fromSlot, slotCount)
    val to = floorMod(toSlot, slotCount)
    var diff = to - from
    val half = slotCount / 2
    if (diff > half) diff -= slotCount
    if (diff < -half) diff += slotCount
    return diff
}

internal data class DetentDragUpdate(
    val activeIndex: Int,
    val unwrappedIndex: Int,
    val stepDelta: Int,
    val previewOffset: Float,
    val targetVisualPos: Float,
)

internal data class DetentReleaseResult(
    val activeIndex: Int,
    val unwrappedIndex: Int,
    val flickStepDelta: Int,
    val targetVisualPos: Float,
)

internal data class RotarySlotVisual(
    val slotIndex: Int,
    /** Continuous horizontal slot coordinate relative to slot 0 (active left anchor). */
    val position: Float,
    val alpha: Float,
    val scale: Float,
    val pillAlpha: Float,
)

internal data class RotaryContentSwipe(
    val baseSlot: Int,
    val nextSlot: Int,
    val progress: Float,
    val baseTranslationXFraction: Float,
    val baseAlpha: Float,
    val baseScale: Float,
    val nextTranslationXFraction: Float,
    val nextAlpha: Float,
    val nextScale: Float,
)

/**
 * Pure-Kotlin magnetic detent physics engine for the drawer's rotary wheel.
 *
 * Models a precision short-throw electromagnetic detent wheel:
 * - Compact short travel per detent (~20 dp; ~100 dp for a full 5-slot cycle).
 * - Inside the magnetic well (`|local| < breakawayFraction`), resists motion with a crisp,
 *   responsive nonlinear preview displacement `sign(local) * 0.28 * (|local| / threshold)^1.30`,
 *   tracking the thumb synchronously and snapping cleanly back on release with zero accidental
 *   switching.
 * - Crossing breakaway immediately advances [unwrappedIndex] by `±1` (with reverse hysteresis
 *   to prevent boundary chatter) so the UI spring snaps abruptly into the next notch with a
 *   crisp haptic tick.
 * - After landing on Sessions, continuing the same drag takes a little more travel.
 *   Release velocity alone cannot carry the wheel past that landing.
 */
internal class RotaryDetentEngine(
    val slotCount: Int = DrawerMode.SLOT_COUNT,
    val detentTravelDp: Float = 20f,
    val breakawayFraction: Float = 0.45f,
    val previewMaxFraction: Float = 0.28f,
    val previewExponent: Float = 1.30f,
    val hysteresisFraction: Float = 0.12f,
    val flickVelocityDpPerSec: Float = 420f,
    val flickMinDragDp: Float = 4f,
    initialSlot: Int = 0,
) {
    init {
        require(slotCount >= 2) { "slotCount must be >= 2" }
        require(detentTravelDp > 0f) { "detentTravelDp must be > 0" }
        require(breakawayFraction in 0.1f..0.9f) { "breakawayFraction out of range" }
    }

    var unwrappedIndex: Int = initialSlot
        private set

    val activeIndex: Int
        get() = floorMod(unwrappedIndex, slotCount)

    var accumulatedDp: Float = 0f
        private set

    var isDragging: Boolean = false
        private set

    private var hasSteppedInGesture: Boolean = false
    private var lastStepDirection: Int = 0
    private var gestureTotalDp: Float = 0f

    val breakawayDp: Float
        get() = detentTravelDp * breakawayFraction

    fun startDrag() {
        isDragging = true
        accumulatedDp = 0f
        hasSteppedInGesture = false
        lastStepDirection = 0
        gestureTotalDp = 0f
    }

    /**
     * Feeds a signed drag delta in dp (positive advances slot +1, negative advances slot -1).
     */
    fun onDragDelta(deltaDp: Float): DetentDragUpdate {
        if (!isDragging) startDrag()
        accumulatedDp += deltaDp
        gestureTotalDp += deltaDp

        var totalStepDelta = 0
        while (true) {
            val dir = sign(accumulatedDp).toInt()
            if (dir == 0) break
            val threshold = currentThresholdDp(dir)
            if (abs(accumulatedDp) + 1e-4f >= threshold) {
                unwrappedIndex += dir
                totalStepDelta += dir
                accumulatedDp -= dir * threshold
                hasSteppedInGesture = true
                lastStepDirection = dir
            } else {
                break
            }
        }

        val preview = previewOffset()
        return DetentDragUpdate(
            activeIndex = activeIndex,
            unwrappedIndex = unwrappedIndex,
            stepDelta = totalStepDelta,
            previewOffset = preview,
            targetVisualPos = unwrappedIndex.toFloat() + preview,
        )
    }

    /**
     * Ends the drag gesture, optionally advancing one extra detent on a crisp high-velocity flick.
     */
    fun endDrag(velocityDpPerSec: Float): DetentReleaseResult {
        var flickStep = 0
        val vDir = sign(velocityDpPerSec).toInt()
        val absV = abs(velocityDpPerSec)

        if (vDir != 0) {
            if (!hasSteppedInGesture) {
                val alignedDrag = gestureTotalDp * vDir
                if (absV >= flickVelocityDpPerSec && (alignedDrag >= flickMinDragDp || abs(gestureTotalDp) >= flickMinDragDp && alignedDrag > 0f)) {
                    unwrappedIndex += vDir
                    flickStep = vDir
                }
            } else if (activeIndex != DrawerMode.SESSIONS.index) {
                val alignedRemainder = accumulatedDp * vDir
                if (absV >= flickVelocityDpPerSec * 1.35f && alignedRemainder >= detentTravelDp * 0.30f) {
                    unwrappedIndex += vDir
                    flickStep = vDir
                }
            }
        }

        isDragging = false
        accumulatedDp = 0f
        hasSteppedInGesture = false
        lastStepDirection = 0
        gestureTotalDp = 0f

        return DetentReleaseResult(
            activeIndex = activeIndex,
            unwrappedIndex = unwrappedIndex,
            flickStepDelta = flickStep,
            targetVisualPos = unwrappedIndex.toFloat(),
        )
    }

    fun cancelDrag(): DetentReleaseResult {
        isDragging = false
        accumulatedDp = 0f
        hasSteppedInGesture = false
        lastStepDirection = 0
        gestureTotalDp = 0f
        return DetentReleaseResult(
            activeIndex = activeIndex,
            unwrappedIndex = unwrappedIndex,
            flickStepDelta = 0,
            targetVisualPos = unwrappedIndex.toFloat(),
        )
    }

    /**
     * Jumps to [targetSlot] via the shortest cyclic path on the ring (at most 2 steps for 5 slots).
     * Returns the signed step delta applied.
     */
    fun selectSlot(targetSlot: Int): Int {
        val delta = shortestCycleDelta(activeIndex, targetSlot, slotCount)
        if (delta != 0) {
            unwrappedIndex += delta
        }
        accumulatedDp = 0f
        isDragging = false
        hasSteppedInGesture = false
        lastStepDirection = 0
        gestureTotalDp = 0f
        return delta
    }

    fun previewOffset(): Float {
        if (!isDragging || accumulatedDp == 0f) return 0f
        val dir = sign(accumulatedDp).toInt()
        val threshold = currentThresholdDp(dir).coerceAtLeast(1e-4f)
        val normalized = (abs(accumulatedDp) / threshold).coerceIn(0f, 1f)
        return dir * previewMaxFraction * normalized.toDouble().pow(previewExponent.toDouble()).toFloat()
    }

    fun targetVisualPosition(): Float = unwrappedIndex.toFloat() + previewOffset()

    private fun currentThresholdDp(direction: Int): Float = when {
        !hasSteppedInGesture -> breakawayDp
        direction == lastStepDirection && activeIndex == DrawerMode.SESSIONS.index -> detentTravelDp * 1.2f
        direction == lastStepDirection -> detentTravelDp
        else -> detentTravelDp * (breakawayFraction + hysteresisFraction)
    }

    companion object {
        // Stepped decay table for slots 0..4 — crisp contrast even on pure OLED black.
        private val SLOT_ALPHAS = floatArrayOf(1.00f, 0.74f, 0.56f, 0.42f, 0.30f)
        private val SLOT_SCALES = floatArrayOf(1.00f, 0.91f, 0.85f, 0.81f, 0.77f)
        private const val LEFT_EXIT_WINDOW = 0.42f

        /**
         * Computes continuous ring slot transforms for the 5-icon header wheel.
         * Slot at `position == 0` is always the active left-anchored slot.
         * When rotating forward, slot 0 softens and exits left while seamlessly emerging at the right end.
         */
        fun slotLayout(visualPos: Float, slotCount: Int = DrawerMode.SLOT_COUNT): List<RotarySlotVisual> {
            val countF = slotCount.toFloat()
            val wrapBoundary = countF - LEFT_EXIT_WINDOW
            return List(slotCount) { slotIndex ->
                val raw = positiveMod(slotIndex.toFloat() - visualPos, countF)
                val pos = if (raw > wrapBoundary) raw - countF else raw
                val alpha: Float
                val scale: Float
                val pillAlpha: Float
                when {
                    pos < 0f -> {
                        val t = ((pos + LEFT_EXIT_WINDOW) / LEFT_EXIT_WINDOW).coerceIn(0f, 1f)
                        alpha = t
                        scale = 0.68f + 0.32f * t
                        pillAlpha = t * t
                    }
                    pos <= (slotCount - 1).toFloat() -> {
                        val i0 = floor(pos).toInt().coerceIn(0, slotCount - 2)
                        val i1 = (i0 + 1).coerceAtMost(slotCount - 1)
                        val f = (pos - i0).coerceIn(0f, 1f)
                        alpha = lerp(alphaAt(i0), alphaAt(i1), f)
                        scale = lerp(scaleAt(i0), scaleAt(i1), f)
                        pillAlpha = if (i0 == 0) (1f - f).coerceIn(0f, 1f).let { it * it } else 0f
                    }
                    else -> {
                        val rightWindow = (wrapBoundary - (slotCount - 1).toFloat()).coerceAtLeast(0.01f)
                        val t = (1f - (pos - (slotCount - 1).toFloat()) / rightWindow).coerceIn(0f, 1f)
                        alpha = alphaAt(slotCount - 1) * t
                        scale = 0.65f + (scaleAt(slotCount - 1) - 0.65f) * t
                        pillAlpha = 0f
                    }
                }
                RotarySlotVisual(
                    slotIndex = slotIndex,
                    position = pos,
                    alpha = alpha.coerceIn(0f, 1f),
                    scale = scale,
                    pillAlpha = pillAlpha.coerceIn(0f, 1f),
                )
            }
        }

        /**
         * Computes 1:1 synchronized horizontal swipe transforms for the drawer body panels.
         */
        fun contentSwipe(visualPos: Float, slotCount: Int = DrawerMode.SLOT_COUNT): RotaryContentSwipe {
            val floored = floor(visualPos).toInt()
            val p = (visualPos - floored.toFloat()).coerceIn(0f, 1f)
            val baseSlot = floorMod(floored, slotCount)
            val nextSlot = floorMod(floored + 1, slotCount)
            return RotaryContentSwipe(
                baseSlot = baseSlot,
                nextSlot = nextSlot,
                progress = p,
                baseTranslationXFraction = -p,
                baseAlpha = 1f - p * 0.55f,
                baseScale = 1f - p * 0.03f,
                nextTranslationXFraction = 1f - p,
                nextAlpha = 0.45f + p * 0.55f,
                nextScale = 0.97f + p * 0.03f,
            )
        }

        private fun alphaAt(index: Int): Float =
            SLOT_ALPHAS.getOrElse(index) { SLOT_ALPHAS.last() }

        private fun scaleAt(index: Int): Float =
            SLOT_SCALES.getOrElse(index) { SLOT_SCALES.last() }

        private fun lerp(a: Float, b: Float, t: Float): Float = a + (b - a) * t
    }
}
