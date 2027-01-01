package fogsong.yoke.ui.screens.drawer

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.ui.theme.BloomDrawerEase
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.launch

internal fun drawerWidthDp(width: Float) = minOf(width * .91f, 412f)

/**
 * Three-way mutually exclusive gesture mode for the drawer's right thumb zone:
 * 1. Tap on scrim -> close drawer
 * 2. Horizontal drag (`|dx| >= |dy|`) -> drag-to-close drawer
 * 3. Vertical drag (`|dy| > |dx|`) -> magnetic rotary detent wheel
 */
internal enum class RightEdgeGestureAxis { UNDECIDED, HORIZONTAL_CLOSE, VERTICAL_WHEEL }

internal fun classifyRightEdgeGesture(
    totalDx: Float,
    totalDy: Float,
    touchSlop: Float,
    wheelEnabled: Boolean,
): RightEdgeGestureAxis {
    val absX = abs(totalDx)
    val absY = abs(totalDy)
    if (absX < touchSlop && absY < touchSlop) return RightEdgeGestureAxis.UNDECIDED
    return if (wheelEnabled && absY > absX) {
        RightEdgeGestureAxis.VERTICAL_WHEEL
    } else {
        RightEdgeGestureAxis.HORIZONTAL_CLOSE
    }
}

@Stable
internal class BloomDrawerState {
    var fraction by mutableFloatStateOf(0f)
        private set
    private var revision = 0

    fun drag(delta: Float) {
        revision++
        fraction = (fraction + delta).coerceIn(0f, 1f)
    }

    suspend fun open() = settle(1f)
    suspend fun close() = settle(0f)

    private suspend fun settle(target: Float) {
        val run = ++revision
        animate(fraction, target, animationSpec = tween(400, easing = BloomDrawerEase)) { value, _ ->
            if (run == revision) fraction = value.coerceIn(0f, 1.025f)
        }
    }
}

@Composable
internal fun BloomDrawer(
    drawerState: BloomDrawerState,
    gesturesEnabled: Boolean,
    drawerContent: @Composable () -> Unit,
    rotaryController: RotaryDrawerController? = null,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val touchCoordinator = LocalStageTouchCoordinator.current
    val showing = drawerState.fraction > 0f
    BackHandler(showing) { scope.launch { drawerState.close() } }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = drawerWidthDp(maxWidth.value).dp
        val px = with(density) { width.toPx().coerceAtLeast(1f) }
        val cardOverlapPx = with(density) { 14.dp.toPx() }
        val leftEdgeOpenPx = with(density) { 36.dp.toPx() }
        val flickPxPerSec = with(density) { 350.dp.toPx() }
        val drag = rememberDraggableState { drawerState.drag(it / px) }
        val swipe = Modifier.draggable(
            drag,
            Orientation.Horizontal,
            enabled = gesturesEnabled,
            onDragStopped = { velocity ->
                if (velocity > flickPxPerSec || (velocity > -flickPxPerSec && drawerState.fraction >= .28f)) {
                    drawerState.open()
                } else {
                    drawerState.close()
                }
            },
        )

        // Content host:
        // 1. Main-pass rightward drag opens drawer anywhere on unconsumed content (lets code blocks scroll first).
        // 2. Initial-pass left-edge (36 dp) rightward drag ensures embedded WebViews never trap drawer opening.
        Box(
            Modifier
                .fillMaxSize()
                .pointerInput(gesturesEnabled, px, leftEdgeOpenPx, touchCoordinator) {
                    if (!gesturesEnabled) return@pointerInput
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        if (touchCoordinator?.isTouchLocked() == true ||
                            down.position.x > leftEdgeOpenPx ||
                            touchCoordinator?.hasActiveStageScroller() != true
                        ) {
                            return@awaitEachGesture
                        }
                        val slop = viewConfiguration.touchSlop
                        val tracker = VelocityTracker()
                        tracker.addPosition(down.uptimeMillis, down.position)
                        var totalDx = 0f
                        var totalDy = 0f
                        var locked = false
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) {
                                if (locked) {
                                    change.consume()
                                    val open = drawerState.fraction >= .40f || tracker.calculateVelocity().x > flickPxPerSec
                                    scope.launch { if (open) drawerState.open() else drawerState.close() }
                                }
                                break
                            }
                            val delta = change.positionChange()
                            tracker.addPosition(change.uptimeMillis, change.position)
                            if (!locked) {
                                totalDx += delta.x
                                totalDy += delta.y
                                if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                                if (totalDx < -slop) break
                                if (totalDx > slop && totalDx > abs(totalDy) * 1.25f) {
                                    locked = true
                                    change.consume()
                                    drawerState.drag(totalDx / px)
                                }
                            } else {
                                change.consume()
                                drawerState.drag(delta.x / px)
                            }
                        }
                    }
                }
                .pointerInput(gesturesEnabled, px, touchCoordinator) {
                    if (!gesturesEnabled) return@pointerInput
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        if (touchCoordinator?.isTouchLocked() == true) return@awaitEachGesture
                        val velocity = VelocityTracker()
                        velocity.addPosition(down.uptimeMillis, down.position)
                        val start = awaitHorizontalTouchSlopOrCancellation(down.id) { change, dx ->
                            if (dx > 0f) {
                                change.consume()
                                drawerState.drag(dx / px)
                            }
                        } ?: return@awaitEachGesture
                        velocity.addPosition(start.uptimeMillis, start.position)
                        val ended = horizontalDrag(start.id) { change ->
                            velocity.addPosition(change.uptimeMillis, change.position)
                            drawerState.drag(change.positionChange().x / px)
                            change.consume()
                        }
                        val open = ended && (drawerState.fraction >= .45f || velocity.calculateVelocity().x > flickPxPerSec)
                        scope.launch { if (open) drawerState.open() else drawerState.close() }
                    }
                },
        ) { content() }

        if (showing) {
            // Unified parent wrapper over BOTH DrawerCard and exposed scrim:
            // One seamless PointerEventPass.Initial right-edge thumb zone covering
            // `[drawerRightPx - 14dp .. screenWidth]` with zero seam split and full tap pass-through
            // inside the card's 14dp margin.
            Box(
                Modifier
                    .fillMaxSize()
                    .pointerInput(rotaryController, px, cardOverlapPx, flickPxPerSec, gesturesEnabled) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                            val drawerRightPx = drawerState.fraction.coerceIn(0f, 1f) * px
                            val startedOnScrim = down.position.x >= drawerRightPx
                            val inRightThumbZone = down.position.x >= (drawerRightPx - cardOverlapPx)
                            if (!inRightThumbZone) return@awaitEachGesture

                            val lockSlop = minOf(viewConfiguration.touchSlop, with(density) { 7.dp.toPx() })
                            val tracker = VelocityTracker()
                            tracker.addPosition(down.uptimeMillis, down.position)
                            var totalDx = 0f
                            var totalDy = 0f
                            var axis = RightEdgeGestureAxis.UNDECIDED
                            try {
                                while (true) {
                                    val event = awaitPointerEvent(PointerEventPass.Initial)
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) {
                                        when (axis) {
                                            RightEdgeGestureAxis.UNDECIDED -> {
                                                if (startedOnScrim) {
                                                    change.consume()
                                                    scope.launch { drawerState.close() }
                                                }
                                            }
                                            RightEdgeGestureAxis.HORIZONTAL_CLOSE -> {
                                                change.consume()
                                                val vx = tracker.calculateVelocity().x
                                                val open = vx > flickPxPerSec ||
                                                    (vx > -flickPxPerSec && drawerState.fraction >= .28f)
                                                scope.launch { if (open) drawerState.open() else drawerState.close() }
                                            }
                                            RightEdgeGestureAxis.VERTICAL_WHEEL -> {
                                                change.consume()
                                                val vyDp = -tracker.calculateVelocity().y / density.density
                                                rotaryController?.endWheelDrag(vyDp)
                                            }
                                        }
                                        break
                                    }
                                    val delta = change.positionChange()
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    when (axis) {
                                        RightEdgeGestureAxis.UNDECIDED -> {
                                            totalDx += delta.x
                                            totalDy += delta.y
                                            val candidate = classifyRightEdgeGesture(
                                                totalDx = totalDx,
                                                totalDy = totalDy,
                                                touchSlop = lockSlop,
                                                wheelEnabled = rotaryController != null,
                                            )
                                            when (candidate) {
                                                RightEdgeGestureAxis.VERTICAL_WHEEL -> {
                                                    axis = RightEdgeGestureAxis.VERTICAL_WHEEL
                                                    change.consume()
                                                    rotaryController?.startWheelDrag()
                                                    val excessDy = totalDy - sign(totalDy) * lockSlop
                                                    if (abs(excessDy) > 0.1f) {
                                                        rotaryController?.onWheelDragDelta(-excessDy / density.density)
                                                    }
                                                }
                                                RightEdgeGestureAxis.HORIZONTAL_CLOSE -> {
                                                    if (startedOnScrim || totalDx < 0f) {
                                                        axis = RightEdgeGestureAxis.HORIZONTAL_CLOSE
                                                        change.consume()
                                                        drawerState.drag(totalDx / px)
                                                    } else {
                                                        // Rightward drag inside drawer card: let card handle.
                                                        break
                                                    }
                                                }
                                                RightEdgeGestureAxis.UNDECIDED -> Unit
                                            }
                                        }
                                        RightEdgeGestureAxis.HORIZONTAL_CLOSE -> {
                                            change.consume()
                                            drawerState.drag(delta.x / px)
                                        }
                                        RightEdgeGestureAxis.VERTICAL_WHEEL -> {
                                            change.consume()
                                            if (delta.y != 0f) {
                                                rotaryController?.onWheelDragDelta(-delta.y / density.density)
                                            }
                                        }
                                    }
                                }
                            } finally {
                                if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL && rotaryController?.wheelActive == true) {
                                    rotaryController.cancelWheelDrag()
                                }
                            }
                        }
                    },
            ) {
                // Backdrop dim (blocks accidental taps from falling through to main content under the scrim)
                Box(
                    Modifier
                        .fillMaxSize()
                        .background(
                            Color(0x5C111427).copy(alpha = .36f * drawerState.fraction.coerceIn(0f, 1f)),
                        )
                        .pointerInput(Unit) {
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = false).consume()
                            }
                        },
                )
                // Drawer card
                Box(
                    Modifier
                        .width(width)
                        .fillMaxHeight()
                        .graphicsLayer { translationX = (drawerState.fraction - 1f) * px }
                        .then(swipe),
                ) {
                    drawerContent()
                }
            }
        }
    }
}
