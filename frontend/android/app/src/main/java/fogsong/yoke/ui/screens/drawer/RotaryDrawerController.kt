package fogsong.yoke.ui.screens.drawer

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalView
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal val RotarySnapSpring = spring<Float>(
    dampingRatio = 0.76f,
    stiffness = 1200f,
    visibilityThreshold = 0.0005f,
)

internal fun rotaryHaptic(mode: DrawerMode, sdk: Int): Int = when {
    mode == DrawerMode.SESSIONS -> HapticFeedbackConstants.LONG_PRESS
    sdk >= 34 -> HapticFeedbackConstants.SEGMENT_TICK
    else -> HapticFeedbackConstants.CLOCK_TICK
}

private fun performRotaryDetentHaptic(view: View, mode: DrawerMode) {
    val primary = rotaryHaptic(mode, Build.VERSION.SDK_INT)
    if (!view.performHapticFeedback(primary) && primary != HapticFeedbackConstants.CLOCK_TICK) {
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }
}

/**
 * Coordinates the pure-Kotlin [RotaryDetentEngine] with a zero-lag dual-channel visual model:
 * - [settledAnim] ONLY animates on discrete detent steps, flicks, or icon taps using a crisp
 *   high-stiffness snap spring, and is NEVER cancelled by subsequent in-well thumb movement.
 * - [liveWellOffset] updates synchronously on the exact pointer event frame while pulling inside
 *   the magnetic well, then springs cleanly back to `0f` if released before breakaway.
 * - `visualPos = settledAnim.value + liveWellOffset` stays 100% C0-continuous across every detent
 *   transition with zero frame lag and crisp haptic feedback.
 */
@Stable
internal class RotaryDrawerController(
    private val scope: CoroutineScope,
    private val onDetentHaptic: (DrawerMode) -> Unit = {},
    initialMode: DrawerMode = DrawerMode.SESSIONS,
) {
    val engine = RotaryDetentEngine(initialSlot = initialMode.index)

    private val settledAnim = Animatable(initialMode.index.toFloat())
    private val impactAnim = Animatable(1f)
    private var liveWellOffset by mutableFloatStateOf(0f)

    private var snapJob: Job? = null
    private var wellReturnJob: Job? = null
    private var impactJob: Job? = null

    var activeIndex by mutableIntStateOf(initialMode.index)
        private set

    val activeMode: DrawerMode
        get() = DrawerMode.fromIndex(activeIndex)

    val visualPos: Float
        get() = settledAnim.value + liveWellOffset

    val impactScale: Float
        get() = impactAnim.value

    var wheelActive by mutableStateOf(false)
        private set

    var lastDirection by mutableIntStateOf(0)
        private set

    fun startWheelDrag() {
        engine.startDrag()
        wheelActive = true
        wellReturnJob?.cancel()
    }

    /**
     * Feeds vertical drag delta in dp.
     * Upward thumb swipe (`deltaY < 0`) passes positive [deltaDp] to advance `+1`.
     */
    fun onWheelDragDelta(deltaDp: Float) {
        if (!wheelActive) startWheelDrag()
        val update = engine.onDragDelta(deltaDp)
        activeIndex = update.activeIndex
        if (update.stepDelta != 0) {
            val beforeVisual = settledAnim.value + liveWellOffset
            lastDirection = if (update.stepDelta > 0) 1 else -1
            wellReturnJob?.cancel()
            liveWellOffset = update.previewOffset
            val startSettled = beforeVisual - liveWellOffset
            triggerImpact()
            animateSettled(from = startSettled, to = update.unwrappedIndex.toFloat())
        } else {
            // Synchronous 120 Hz tracking inside the magnetic well — never cancels an in-flight snap.
            wellReturnJob?.cancel()
            liveWellOffset = update.previewOffset
        }
    }

    fun endWheelDrag(velocityDpPerSec: Float) {
        val beforeVisual = settledAnim.value + liveWellOffset
        val result = engine.endDrag(velocityDpPerSec)
        activeIndex = result.activeIndex
        wheelActive = false
        if (result.flickStepDelta != 0) {
            lastDirection = if (result.flickStepDelta > 0) 1 else -1
            wellReturnJob?.cancel()
            liveWellOffset = 0f
            triggerImpact()
            animateSettled(from = beforeVisual, to = result.targetVisualPos)
        } else {
            releaseWellBackToZero()
        }
    }

    fun cancelWheelDrag() {
        val result = engine.cancelDrag()
        activeIndex = result.activeIndex
        wheelActive = false
        releaseWellBackToZero()
    }

    /**
     * Rotates to [mode] along the shortest cyclic path on the 5-slot ring (max 2 steps).
     */
    fun selectMode(mode: DrawerMode, withHaptic: Boolean = true) {
        val beforeVisual = settledAnim.value + liveWellOffset
        val delta = engine.selectSlot(mode.index)
        activeIndex = engine.activeIndex
        wheelActive = false
        wellReturnJob?.cancel()
        liveWellOffset = 0f
        if (delta != 0) {
            lastDirection = if (delta > 0) 1 else -1
            triggerImpact(withHaptic)
        }
        animateSettled(from = beforeVisual, to = engine.targetVisualPosition())
    }

    private fun animateSettled(from: Float, to: Float) {
        snapJob?.cancel()
        snapJob = scope.launch {
            settledAnim.snapTo(from)
            settledAnim.animateTo(to, animationSpec = RotarySnapSpring)
        }
    }

    private fun releaseWellBackToZero() {
        val start = liveWellOffset
        if (abs(start) <= 0.0005f) {
            liveWellOffset = 0f
            return
        }
        wellReturnJob?.cancel()
        wellReturnJob = scope.launch {
            animate(start, 0f, animationSpec = RotarySnapSpring) { value, _ ->
                liveWellOffset = value
            }
        }
    }

    private fun triggerImpact(withHaptic: Boolean = true) {
        if (withHaptic) onDetentHaptic(activeMode)
        impactJob?.cancel()
        impactJob = scope.launch {
            impactAnim.snapTo(1f)
            impactAnim.animateTo(1.05f, tween(55))
            impactAnim.animateTo(1f, spring(dampingRatio = 0.68f, stiffness = 1000f))
        }
    }
}

@Composable
internal fun rememberRotaryDrawerController(
    initialMode: DrawerMode = DrawerMode.SESSIONS,
): RotaryDrawerController {
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    return remember(scope, view) {
        RotaryDrawerController(
            scope = scope,
            onDetentHaptic = { performRotaryDetentHaptic(view, it) },
            initialMode = initialMode,
        )
    }
}
