package com.arteam.node.ui.screens.drawer

import androidx.activity.compose.BackHandler
import kotlinx.coroutines.launch
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.arteam.node.ui.theme.BloomDrawerEase

internal fun drawerWidthDp(width: Float) = minOf(width * .91f, 412f)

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
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val showing = drawerState.fraction > 0f
    BackHandler(showing) { scope.launch { drawerState.close() } }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = drawerWidthDp(maxWidth.value).dp
        val px = with(density) { width.toPx().coerceAtLeast(1f) }
        val drag = rememberDraggableState { drawerState.drag(it / px) }
        val swipe = Modifier.draggable(drag, Orientation.Horizontal, enabled = gesturesEnabled,
            onDragStopped = { velocity ->
                val flick = with(density) { 350.dp.toPx() }
                if (velocity > flick || (velocity > -flick && drawerState.fraction >= .45f))
                    drawerState.open() else drawerState.close()
            })
        // Observe the edge on the parent so taps still reach menu and list controls.
        Box(Modifier.fillMaxSize().pointerInput(gesturesEnabled, px) {
            if (!gesturesEnabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (down.position.x > 22.dp.toPx()) return@awaitEachGesture
                val velocity = VelocityTracker()
                velocity.addPosition(down.uptimeMillis, down.position)
                val start = awaitHorizontalTouchSlopOrCancellation(down.id) { change, dx ->
                    if (dx > 0f) {
                        change.consume()
                        drawerState.drag(dx / px)
                    }
                } ?: return@awaitEachGesture
                val ended = horizontalDrag(start.id) { change ->
                    velocity.addPosition(change.uptimeMillis, change.position)
                    drawerState.drag(change.positionChange().x / px)
                    change.consume()
                }
                val open = ended && (drawerState.fraction >= .45f || velocity.calculateVelocity().x > 350.dp.toPx())
                scope.launch { if (open) drawerState.open() else drawerState.close() }
            }
        }) { content() }
        if (showing) {
            Box(Modifier.fillMaxSize().background(Color(0x5C111427).copy(
                alpha = .36f * drawerState.fraction.coerceIn(0f, 1f)))
                .clickable(remember { MutableInteractionSource() }, indication = null) {
                    scope.launch { drawerState.close() }
                })
            Box(Modifier.width(width).fillMaxHeight().graphicsLayer {
                translationX = (drawerState.fraction - 1f) * px
            }.then(swipe)) { drawerContent() }
        }
    }
}
