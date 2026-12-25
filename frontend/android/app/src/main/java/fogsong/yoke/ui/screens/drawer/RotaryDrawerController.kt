package fogsong.yoke.ui.screens.drawer

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.PI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal val RotarySnapSpring = spring<Float>(
    dampingRatio = 0.72f,
    stiffness = 760f,
    visibilityThreshold = 0.0005f,
)

internal fun performRotaryDetentHaptic(view: View?) {
    if (view == null) return
    val primary = if (Build.VERSION.SDK_INT >= 34) {
        HapticFeedbackConstants.SEGMENT_TICK
    } else {
        HapticFeedbackConstants.CLOCK_TICK
    }
    if (!view.performHapticFeedback(primary)) {
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }
}

/**
 * Coordinates the pure-Kotlin [RotaryDetentEngine] with high-stiffness spring visuals,
 * impact micro-bounce, right-edge mechanical tick feedback, and crisp haptic ticks.
 */
@Stable
internal class RotaryDrawerController(
    private val scope: CoroutineScope,
    private val onDetentHaptic: () -> Unit = {},
    initialMode: DrawerMode = DrawerMode.SESSIONS,
) {
    val engine = RotaryDetentEngine(initialSlot = initialMode.index)

    private val visualAnim = Animatable(initialMode.index.toFloat())
    private val impactAnim = Animatable(1f)
    private val tickFlashAnim = Animatable(0f)
    private val ticksAlphaAnim = Animatable(0f)

    private var snapJob: Job? = null
    private var impactJob: Job? = null
    private var hideTicksJob: Job? = null

    var activeIndex by mutableIntStateOf(initialMode.index)
        private set

    val activeMode: DrawerMode
        get() = DrawerMode.fromIndex(activeIndex)

    val visualPos: Float
        get() = visualAnim.value

    val impactScale: Float
        get() = impactAnim.value

    val ticksAlpha: Float
        get() = ticksAlphaAnim.value

    val tickFlash: Float
        get() = tickFlashAnim.value

    var tickScrollDp by mutableFloatStateOf(0f)
        private set

    var wheelActive by mutableStateOf(false)
        private set

    var lastDirection by mutableIntStateOf(0)
        private set

    fun startWheelDrag() {
        engine.startDrag()
        wheelActive = true
        hideTicksJob?.cancel()
        scope.launch {
            ticksAlphaAnim.animateTo(1f, tween(80))
        }
    }

    /**
     * Feeds vertical drag delta in dp.
     * Note: upward thumb swipe (`deltaY < 0`) passes positive [deltaDp] to advance `+1`.
     */
    fun onWheelDragDelta(deltaDp: Float) {
        if (!wheelActive) startWheelDrag()
        tickScrollDp += deltaDp
        val update = engine.onDragDelta(deltaDp)
        activeIndex = update.activeIndex
        if (update.stepDelta != 0) {
            lastDirection = if (update.stepDelta > 0) 1 else -1
            onDetentHaptic()
            triggerImpactAndFlash()
            animateVisualTo(update.targetVisualPos)
        } else {
            // While inside the magnetic well, follow the damped preview offset crisply.
            val currentSnapActive = snapJob?.isActive == true
            if (currentSnapActive) {
                // Keep spring moving toward the latest target cleanly without jarring jumps.
                animateVisualTo(update.targetVisualPos)
            } else {
                scope.launch {
                    visualAnim.snapTo(update.targetVisualPos)
                }
            }
        }
    }

    fun endWheelDrag(velocityDpPerSec: Float) {
        val result = engine.endDrag(velocityDpPerSec)
        activeIndex = result.activeIndex
        if (result.flickStepDelta != 0) {
            lastDirection = if (result.flickStepDelta > 0) 1 else -1
            onDetentHaptic()
            triggerImpactAndFlash()
        }
        animateVisualTo(result.targetVisualPos)
        scheduleHideTicks()
    }

    fun cancelWheelDrag() {
        val result = engine.cancelDrag()
        activeIndex = result.activeIndex
        animateVisualTo(result.targetVisualPos)
        scheduleHideTicks()
    }

    /**
     * Rotates to [mode] along the shortest cyclic path on the 5-slot ring (max 2 steps).
     */
    fun selectMode(mode: DrawerMode, withHaptic: Boolean = true) {
        val delta = engine.selectSlot(mode.index)
        activeIndex = engine.activeIndex
        if (delta != 0) {
            lastDirection = if (delta > 0) 1 else -1
            if (withHaptic) onDetentHaptic()
            triggerImpactAndFlash()
            animateVisualTo(engine.targetVisualPosition())
        } else {
            animateVisualTo(engine.targetVisualPosition())
        }
    }

    private fun animateVisualTo(target: Float) {
        snapJob?.cancel()
        snapJob = scope.launch {
            visualAnim.animateTo(target, animationSpec = RotarySnapSpring)
        }
    }

    private fun triggerImpactAndFlash() {
        impactJob?.cancel()
        impactJob = scope.launch {
            impactAnim.snapTo(1f)
            launch {
                tickFlashAnim.snapTo(1f)
                tickFlashAnim.animateTo(0f, tween(210))
            }
            impactAnim.animateTo(1.04f, tween(65))
            impactAnim.animateTo(1f, spring(dampingRatio = 0.68f, stiffness = 920f))
        }
    }

    private fun scheduleHideTicks() {
        wheelActive = false
        hideTicksJob?.cancel()
        hideTicksJob = scope.launch {
            delay(260L)
            ticksAlphaAnim.animateTo(0f, tween(180))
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
            onDetentHaptic = { performRotaryDetentHaptic(view) },
            initialMode = initialMode,
        )
    }
}

/**
 * Refined mechanical scale indicator shown along the drawer's right edge while rotating.
 * Scrolls smoothly with the thumb, flashes crisply on detent impact, and fades out ~260 ms after release.
 */
@Composable
internal fun RotaryEdgeTicksOverlay(
    controller: RotaryDrawerController,
    modifier: Modifier = Modifier,
) {
    val alpha = controller.ticksAlpha
    if (alpha <= 0.005f) return
    val bloom = LocalBloomColors.current
    val flash = controller.tickFlash
    val scrollDp = controller.tickScrollDp

    Canvas(
        modifier = modifier
            .width(18.dp)
            .fillMaxHeight()
            .graphicsLayer { this.alpha = alpha },
    ) {
        val centerY = size.height * 0.50f
        val tickStepPx = 11.dp.toPx()
        val halfWindowPx = 92.dp.toPx()
        val phasePx = (scrollDp * density) % tickStepPx
        val totalHalfTicks = (halfWindowPx / tickStepPx).toInt() + 1
        val rightX = size.width - 3.dp.toPx()

        for (i in -totalHalfTicks..totalHalfTicks) {
            val y = centerY + i * tickStepPx - phasePx
            val dist = abs(y - centerY)
            if (dist > halfWindowPx) continue
            val norm = (dist / halfWindowPx).coerceIn(0f, 1f)
            val envelope = cos(norm * PI * 0.5).toFloat().coerceIn(0f, 1f)
            val isMajor = i == 0
            val baseLen = (if (isMajor) 9.5.dp else 4.5.dp).toPx() +
                (if (isMajor) 3.5.dp.toPx() * flash else 1.5.dp.toPx() * envelope)
            val stroke = (if (isMajor) 2.0.dp else 1.15.dp).toPx()
            val color = if (isMajor) {
                lerp(bloom.strong, bloom.accent, (0.35f + 0.65f * flash).coerceIn(0f, 1f))
                    .copy(alpha = (0.72f + 0.28f * flash) * envelope)
            } else {
                bloom.dim.copy(alpha = 0.55f * envelope)
            }
            drawLine(
                color = color,
                start = Offset(rightX - baseLen, y),
                end = Offset(rightX, y),
                strokeWidth = stroke,
                cap = StrokeCap.Round,
            )
        }
    }
}
