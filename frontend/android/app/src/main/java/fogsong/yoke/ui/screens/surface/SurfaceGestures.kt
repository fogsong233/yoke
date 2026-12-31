package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import me.saket.telephoto.zoomable.ZoomableState

// A direct gesture belongs to the geometry on which it began. Let Telephoto own all
// multi-touch gestures and never turn the second finger lifting into a remote tap.
internal fun Modifier.directSurfaceInput(
    input: SurfaceInput?,
    zoom: ZoomableState,
    remote: IntSize,
): Modifier = if (input == null) this else pointerInput(input, zoom, remote) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val mapping = SurfaceMapping(zoom.transformedContentBounds, remote)
        val start = mapping.toRemote(down.position) ?: return@awaitEachGesture
        var dragging = false
        while (true) {
            val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: break
            if (change.id != down.id || change.isConsumed || zoom.transformedContentBounds != mapping.bounds) break
            dragging = dragging || (change.position - down.position).getDistance() >= viewConfiguration.touchSlop
            if (dragging) change.consume()
            if (!change.pressed) {
                val end = mapping.toRemote(change.position, clamp = dragging) ?: break
                if (dragging) input.drag(start, end, change.uptimeMillis - down.uptimeMillis)
                else input.click(end)
                break
            }
        }
    }
}

@Composable
internal fun RemoteCursor(point: Offset) {
    Canvas(Modifier.fillMaxSize()) {
        val shape = Path().apply {
            moveTo(0f, 0f)
            lineTo(1.dp.toPx(), 19.dp.toPx())
            lineTo(6.dp.toPx(), 14.dp.toPx())
            lineTo(10.dp.toPx(), 22.dp.toPx())
            lineTo(14.dp.toPx(), 20.dp.toPx())
            lineTo(10.dp.toPx(), 12.dp.toPx())
            lineTo(17.dp.toPx(), 12.dp.toPx())
            close()
        }
        translate(point.x, point.y) {
            drawPath(shape, Color.White, style = Stroke(width = 2.5.dp.toPx()))
            drawPath(shape, Color.Black)
        }
    }
}

@Composable
internal fun RemoteTrackpad(
    input: SurfaceInput,
    zoom: ZoomableState,
    viewport: IntSize,
    remote: IntSize,
    cursor: () -> Offset,
    moveCursor: (Offset) -> Unit,
) {
    var anchor by remember(input) { mutableStateOf<Offset?>(null) }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            Modifier.fillMaxWidth().height(112.dp)
                .background(Color.White.copy(alpha = .095f), RoundedCornerShape(8.dp))
                .semantics { contentDescription = UiText.remote_trackpad }
                .pointerInput(input, zoom, viewport, remote) {
                    awaitEachGesture {
                        val first = awaitFirstDown()
                        val mapping = SurfaceMapping(zoom.transformedContentBounds, remote)
                        if (mapping.bounds.isEmpty) return@awaitEachGesture
                        val window = mapping.bounds.intersect(Rect(0f, 0f, viewport.width.toFloat(), viewport.height.toFloat()))
                        if (window.isEmpty) return@awaitEachGesture
                        val initial = cursor()
                        var pair = false
                        var dragging = false
                        var moved = false
                        var travel = Offset.Zero
                        var wheel = Offset.Zero
                        var last = first.uptimeMillis
                        while (true) {
                            val event = awaitPointerEvent()
                            if (event.changes.any { it.isConsumed } || mapping.bounds != zoom.transformedContentBounds) break
                            val count = event.changes.count { it.pressed }
                            val now = event.changes.first().uptimeMillis
                            if (count == 0) {
                                if (pair) {
                                    if (!moved) input.click(initial, right = true)
                                    else if (wheel != Offset.Zero) input.scroll(initial, -wheel)
                                } else if (dragging) input.drag(initial, cursor(), now - first.uptimeMillis)
                                else if (!moved && anchor == null) input.click(initial)
                                else if (anchor == null) input.move(cursor())
                                break
                            }
                            pair = pair || count > 1
                            if (pair && count == 1) continue
                            val delta = event.calculatePan()
                            travel += delta
                            if (!pair && !moved && anchor == null &&
                                now - first.uptimeMillis >= viewConfiguration.longPressTimeoutMillis) dragging = true
                            if (!moved && travel.getDistance() < viewConfiguration.touchSlop) continue
                            val step = if (moved) delta else travel
                            moved = true
                            event.changes.forEach { it.consume() }
                            if (pair) {
                                wheel += step
                                if (now - last >= 60 && wheel != Offset.Zero) {
                                    input.scroll(initial, -wheel)
                                    wheel = Offset.Zero
                                    last = now
                                }
                            } else {
                                val target = mapping.toView(cursor()) + step
                                val next = mapping.toRemote(Offset(
                                    target.x.coerceIn(window.left, window.right),
                                    target.y.coerceIn(window.top, window.bottom),
                                ), clamp = true) ?: break
                                moveCursor(next)
                                if (!dragging && anchor == null && now - last >= 60) {
                                    input.move(next)
                                    last = now
                                }
                            }
                        }
                    }
                },
        )
        KeyRow {
            CommandKey(UiText.remote_left) { anchor = null; input.click(cursor()) }
            CommandKey(UiText.remote_drag, anchor != null) {
                val start = anchor
                if (start == null) anchor = cursor()
                else {
                    input.drag(start, cursor(), 280)
                    anchor = null
                }
            }
            CommandKey(UiText.remote_right) { anchor = null; input.click(cursor(), right = true) }
        }
    }
}
