package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlin.math.abs
import kotlin.math.roundToInt

private val MouseWidth = 92.dp
private val MouseHeight = 132.dp
private val CrossTrackSize = 136.dp

internal data class VirtualMouseLayout(
    val cursorView: Offset,
    val bodyTopLeft: Offset,
)

/**
 * Pure layout solver where the arrow cursor is the primary target able to reach every pixel of
 * [visibleContentBounds] (including the bottom taskbar and far right edge), while the frosted
 * mouse body trails at `-cursorOffsetFromBody` and clamps smoothly at the viewport edges so
 * continuing to drag past the bottom/right edge extends the pointer cleanly below/past the body.
 */
internal fun computeVirtualMouseLayout(
    rawCursor: Offset,
    cursorOffsetFromBody: Offset,
    visibleContentBounds: Rect,
    viewport: IntSize,
    rightMarginPx: Float,
    imeInsetPx: Float,
    bodyW: Float,
    bodyH: Float,
): VirtualMouseLayout {
    val clampedCursor = if (visibleContentBounds.isEmpty) {
        rawCursor
    } else {
        Offset(
            rawCursor.x.coerceIn(visibleContentBounds.left, visibleContentBounds.right),
            rawCursor.y.coerceIn(visibleContentBounds.top, visibleContentBounds.bottom),
        )
    }
    val desiredBody = clampedCursor - cursorOffsetFromBody
    val maxBodyX = (viewport.width - rightMarginPx - bodyW - 8f).coerceAtLeast(8f)
    val maxBodyY = (viewport.height - imeInsetPx - bodyH - 8f).coerceAtLeast(8f)
    val clampedBody = Offset(
        desiredBody.x.coerceIn(8f, maxBodyX),
        desiredBody.y.coerceIn(8f, maxBodyY),
    )
    return VirtualMouseLayout(cursorView = clampedCursor, bodyTopLeft = clampedBody)
}

/**
 * Pure helper computing the cursor tip position (in view pixels) anchored above-left of the
 * virtual mouse body so the user's thumb never occludes the target pixel.
 */
internal fun virtualMouseCursorViewPos(
    bodyTopLeft: Offset,
    cursorOffset: Offset,
    visibleContentBounds: Rect,
): Offset {
    if (visibleContentBounds.isEmpty) return bodyTopLeft + cursorOffset
    val raw = bodyTopLeft + cursorOffset
    return Offset(
        raw.x.coerceIn(visibleContentBounds.left, visibleContentBounds.right),
        raw.y.coerceIn(visibleContentBounds.top, visibleContentBounds.bottom),
    )
}

/**
 * Constrains a 2D drag vector strictly onto the `+` cross scroll track (vertical or horizontal arm),
 * keeping the glowing puck inside the cross arms just like the reference virtual mouse.
 */
internal fun clampCrossScrollStick(raw: Offset, maxStickPx: Float): Offset {
    val x = raw.x.coerceIn(-maxStickPx, maxStickPx)
    val y = raw.y.coerceIn(-maxStickPx, maxStickPx)
    return if (abs(x) > abs(y)) Offset(x, 0f) else Offset(0f, y)
}

internal enum class VirtualMousePart { NONE, LEFT_BUTTON, RIGHT_BUTTON, SCROLL_WHEEL, PALM }

/**
 * Classifies a local touch inside the [MouseWidth] x [MouseHeight] virtual mouse widget.
 */
internal fun hitTestVirtualMouse(local: Offset, width: Float, height: Float): VirtualMousePart {
    if (width <= 0f || height <= 0f) return VirtualMousePart.NONE
    val nx = local.x / width
    val ny = local.y / height
    if (nx !in 0f..1f || ny !in 0f..1f) return VirtualMousePart.NONE
    if (ny > 0.46f) return VirtualMousePart.PALM
    if (nx in 0.37f..0.63f && ny in 0.06f..0.44f) return VirtualMousePart.SCROLL_WHEEL
    return if (nx < 0.5f) VirtualMousePart.LEFT_BUTTON else VirtualMousePart.RIGHT_BUTTON
}

/**
 * Right-side Precision Mini-Mouse (`虚拟鼠标`):
 * - Collapsed: compact white mouse pill docked near lower-right (draggable to reposition, tap to expand).
 * - Expanded: translucent frosted virtual mouse silhouette with offset cursor aiming:
 *   - Upper-left = Left-Click (or press-and-drag = Left-Button Drag)
 *   - Upper-right = Right-Click
 *   - Upper-center capsule (`▲/▼`) = morphs into a 4-way `+` cross scroll track with blue thumb puck
 *   - Lower palm (`=`) = sub-pixel gliding of mouse + remote cursor
 *   - Attached `✕` badge = collapse back to mini-mouse FAB.
 */
@Composable
internal fun BoxScope.RemoteVirtualMouse(
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    viewport: IntSize,
    contentBounds: Rect,
    remote: IntSize,
    input: SurfaceInput,
    modifiers: RemoteModifierState,
    rightMarginPx: Float,
    imeInsetPx: Float,
    supportsLiveDrag: Boolean = false,
    onCursorFocus: (Offset) -> Unit,
    onRipple: (Offset, Boolean) -> Unit,
) {
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val bodyW = with(density) { MouseWidth.toPx() }
    val bodyH = with(density) { MouseHeight.toPx() }
    val cursorOffset = with(density) { Offset(-22.dp.toPx(), -24.dp.toPx()) }
    val fabSizePx = with(density) { 42.dp.toPx() }
    val edgePadPx = with(density) { 12.dp.toPx() }

    val latestBounds by rememberUpdatedState(contentBounds)
    val latestInput by rememberUpdatedState(input)
    val latestRemote by rememberUpdatedState(remote)
    val latestViewport by rememberUpdatedState(viewport)
    val latestRightMargin by rememberUpdatedState(rightMarginPx)
    val latestImeInset by rememberUpdatedState(imeInsetPx)
    val latestSupportsLiveDrag by rememberUpdatedState(supportsLiveDrag)
    val latestOnCursorFocus by rememberUpdatedState(onCursorFocus)
    val latestOnRipple by rememberUpdatedState(onRipple)

    // Collapsed mini-mouse FAB offset (relative to lower-right anchor)
    var fabOffset by remember(viewport.width, viewport.height) { mutableStateOf(Offset.Zero) }

    if (!expanded) {
        val visibleBottomOffset = imeInsetPx.coerceAtLeast(0f)
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = with(density) { (rightMarginPx + edgePadPx).toDp() }, bottom = with(density) { (visibleBottomOffset + 22.dp.toPx()).toDp() })
                .offset { IntOffset(fabOffset.x.roundToInt(), fabOffset.y.roundToInt()) }
                .size(42.dp)
                .clip(CircleShape)
                .background(Color(0xD91A1E28))
                .border(1.2.dp, Color.White.copy(alpha = 0.28f), CircleShape)
                .semantics {
                    contentDescription = UiText.remote_mini_mouse
                    role = Role.Button
                }
                .pointerInput(viewport, rightMarginPx) {
                    val maxLeft = (viewport.width - rightMarginPx - fabSizePx - edgePadPx * 2).coerceAtLeast(0f)
                    val maxUp = (viewport.height - fabSizePx - 80.dp.toPx()).coerceAtLeast(0f)
                    detectDragGestures { change, dragAmount ->
                        change.consume()
                        fabOffset = Offset(
                            (fabOffset.x + dragAmount.x).coerceIn(-maxLeft, 0f),
                            (fabOffset.y + dragAmount.y).coerceIn(-maxUp, 0f),
                        )
                    }
                }
                .clickable { onExpandedChange(true) },
            contentAlignment = Alignment.Center,
        ) {
            MiniMouseGlyph(Modifier.size(22.dp))
        }
        return
    }

    // Clamp cursor across the entire visible remote content so dragging past the bottom/right edge
    // keeps the mouse body pinned at the edge while the arrow pointer extends smoothly to reach the taskbar/edge.
    val visibleRect = remember(viewport, contentBounds, imeInsetPx) {
        if (contentBounds.isEmpty || viewport.width <= 0 || viewport.height <= 0) Rect.Zero
        else contentBounds.intersect(
            Rect(0f, 0f, viewport.width.toFloat(), (viewport.height - imeInsetPx).coerceAtLeast(1f)),
        )
    }

    // Expanded virtual mouse cursor position in viewport px (single stable MutableState across resizes).
    var cursorPos by remember { mutableStateOf<Offset?>(null) }
    LaunchedEffect(viewport.width > 0, viewport.height > 0) {
        if (cursorPos == null && viewport.width > 0 && viewport.height > 0) {
            val initBodyX = (viewport.width - rightMarginPx - bodyW - 28f).coerceAtLeast(36f)
            val initBodyY = ((viewport.height - imeInsetPx - bodyH) * 0.52f).coerceAtLeast(48f)
            cursorPos = Offset(initBodyX, initBodyY) + cursorOffset
        }
    }

    val rawCursor = cursorPos ?: (
        Offset(
            (viewport.width - rightMarginPx - bodyW - 28f).coerceAtLeast(36f),
            ((viewport.height - imeInsetPx - bodyH) * 0.52f).coerceAtLeast(48f),
        ) + cursorOffset
        )
    val mouseLayout = remember(rawCursor, visibleRect, viewport, rightMarginPx, imeInsetPx, bodyW, bodyH, cursorOffset) {
        computeVirtualMouseLayout(
            rawCursor = rawCursor,
            cursorOffsetFromBody = cursorOffset,
            visibleContentBounds = visibleRect,
            viewport = viewport,
            rightMarginPx = rightMarginPx,
            imeInsetPx = imeInsetPx,
            bodyW = bodyW,
            bodyH = bodyH,
        )
    }
    val clampedBody = mouseLayout.bodyTopLeft
    val cursorView = mouseLayout.cursorView
    val latestCursorView by rememberUpdatedState(cursorView)
    val latestVisibleRect by rememberUpdatedState(visibleRect)

    var activePart by remember { mutableStateOf(VirtualMousePart.NONE) }
    var scrollStick by remember { mutableStateOf(Offset.Zero) }
    var draggingLeft by remember { mutableStateOf(false) }

    // Continuous 4-way scroll ticker while the scroll capsule is morphed into the + cross track.
    LaunchedEffect(activePart == VirtualMousePart.SCROLL_WHEEL) {
        if (activePart != VirtualMousePart.SCROLL_WHEEL) return@LaunchedEffect
        while (isActive) {
            val stick = scrollStick
            if (stick.getDistance() > 4f) {
                val bounds = latestBounds
                val targetView = latestCursorView
                val remotePt = SurfaceMapping(bounds, latestRemote).toRemote(targetView, clamp = true)
                if (remotePt != null) {
                    val dx = if (abs(stick.x) > 8f) stick.x * 2.2f else 0f
                    val dy = if (abs(stick.y) > 8f) stick.y * 2.6f else 0f
                    if (dx != 0f || dy != 0f) {
                        modifiers.markCtrlUsed()
                        latestInput.scroll(remotePt, Offset(dx, dy), modifiers.activeModifiers)
                    }
                }
            }
            delay(24)
        }
    }

    val crossMode = activePart == VirtualMousePart.SCROLL_WHEEL
    val badgePad = 10.dp
    val crossShiftX = if (crossMode) with(density) { ((MouseWidth - CrossTrackSize) / 2).toPx() } else 0f
    val crossShiftY = if (crossMode) with(density) { ((MouseHeight - CrossTrackSize) / 2).toPx() } else 0f

    // Outer container encompasses both the mouse body AND the bottom-right dismiss badge so
    // tapping `✕` stays 100% inside parent bounds and never collides with PALM pointerInput.
    Box(
        modifier = Modifier
            .offset {
                IntOffset(
                    (clampedBody.x + crossShiftX).roundToInt(),
                    (clampedBody.y + crossShiftY).roundToInt(),
                )
            }
            .size(
                width = if (crossMode) CrossTrackSize else MouseWidth + badgePad,
                height = if (crossMode) CrossTrackSize else MouseHeight + badgePad,
            ),
    ) {
        Box(
            modifier = Modifier
                .size(if (crossMode) CrossTrackSize else MouseWidth, if (crossMode) CrossTrackSize else MouseHeight)
                .pointerInput(bodyW, bodyH, cursorOffset) {
                    val maxStickPx = 42.dp.toPx()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        val part = hitTestVirtualMouse(down.position, bodyW, bodyH)
                        if (part == VirtualMousePart.NONE) return@awaitEachGesture
                        down.consume()
                        activePart = part
                        scrollStick = Offset.Zero
                        draggingLeft = false

                        // Sync raw cursorPos to clamped cursorView on drag start so rotation never causes a jump.
                        cursorPos = latestCursorView
                        val startBounds = latestBounds
                        val startView = latestCursorView
                        val startRemote = SurfaceMapping(startBounds, latestRemote).toRemote(startView, clamp = true)
                        var moved = false
                        var travel = Offset.Zero
                        var lastMoveSent = down.uptimeMillis
                        var liveDragActive = false
                        var liveDragInput: SurfaceInput? = null
                        var lastDragRemote: Offset? = null

                        fun releaseLiveDrag(target: Offset? = null) {
                            if (!liveDragActive) return
                            liveDragActive = false
                            val sender = liveDragInput
                            liveDragInput = null
                            sender?.up(target ?: lastDragRemote, "left")
                        }

                        try {
                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if (!change.pressed) {
                                    // Ignore cancelled gestures (ACTION_CANCEL delivers consumed up events).
                                    if (!change.changedToUp()) break
                                    change.consume()
                                    val endBounds = latestBounds
                                    val endView = latestCursorView
                                    val endRemote = SurfaceMapping(endBounds, latestRemote).toRemote(endView, clamp = true)
                                    when (part) {
                                        VirtualMousePart.LEFT_BUTTON -> {
                                            if (liveDragActive) {
                                                val releasePoint = endRemote ?: lastDragRemote
                                                releaseLiveDrag(releasePoint)
                                                releasePoint?.let(latestOnCursorFocus)
                                            } else if (draggingLeft && startRemote != null && endRemote != null) {
                                                modifiers.markCtrlUsed()
                                                if (latestInput.drag(
                                                        startRemote,
                                                        endRemote,
                                                        change.uptimeMillis - down.uptimeMillis,
                                                        modifiers.activeModifiers,
                                                    )
                                                ) {
                                                    latestOnCursorFocus(endRemote)
                                                }
                                            } else if (!moved && endRemote != null) {
                                                val right = modifiers.rightClickActive
                                                if (latestInput.click(endRemote, right = right, modifiers = modifiers.activeModifiers)) {
                                                    modifiers.consumeClickRight()
                                                    latestOnCursorFocus(endRemote)
                                                    latestOnRipple(endView, right)
                                                }
                                            }
                                        }
                                        VirtualMousePart.RIGHT_BUTTON -> {
                                            if (!moved && endRemote != null) {
                                                if (latestInput.click(endRemote, right = true, modifiers = modifiers.activeModifiers)) {
                                                    modifiers.markCtrlUsed()
                                                    latestOnCursorFocus(endRemote)
                                                    latestOnRipple(endView, true)
                                                }
                                            }
                                        }
                                        VirtualMousePart.PALM -> {
                                            if (endRemote != null) {
                                                latestInput.move(endRemote)
                                                latestOnCursorFocus(endRemote)
                                            }
                                        }
                                        VirtualMousePart.SCROLL_WHEEL, VirtualMousePart.NONE -> Unit
                                    }
                                    break
                                }
                                val delta = change.positionChange()
                                if (delta != Offset.Zero) {
                                    change.consume()
                                    travel += delta
                                    if (!moved && travel.getDistance() >= viewConfiguration.touchSlop * 0.65f) {
                                        moved = true
                                        if (part == VirtualMousePart.LEFT_BUTTON) {
                                            draggingLeft = true
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            if (latestSupportsLiveDrag && startRemote != null) {
                                                val sender = latestInput
                                                modifiers.markCtrlUsed()
                                                if (sender.down(startRemote, "left", modifiers.activeModifiers)) {
                                                    liveDragActive = true
                                                    liveDragInput = sender
                                                    lastDragRemote = startRemote
                                                    lastMoveSent = change.uptimeMillis
                                                }
                                            }
                                        }
                                    }
                                    when (part) {
                                        VirtualMousePart.PALM, VirtualMousePart.LEFT_BUTTON -> {
                                            if (part == VirtualMousePart.PALM || draggingLeft) {
                                                val rect = latestVisibleRect
                                                val base = cursorPos ?: latestCursorView
                                                val nextCursor = if (rect.isEmpty) {
                                                    base + delta
                                                } else {
                                                    Offset(
                                                        (base.x + delta.x).coerceIn(rect.left, rect.right),
                                                        (base.y + delta.y).coerceIn(rect.top, rect.bottom),
                                                    )
                                                }
                                                cursorPos = nextCursor
                                                if ((part == VirtualMousePart.PALM || liveDragActive) && change.uptimeMillis - lastMoveSent >= 16L) {
                                                    val curBounds = latestBounds
                                                    SurfaceMapping(curBounds, latestRemote).toRemote(nextCursor, clamp = true)?.let {
                                                        val sender = if (liveDragActive) liveDragInput else latestInput
                                                        sender?.move(it)
                                                        if (liveDragActive) lastDragRemote = it
                                                    }
                                                    lastMoveSent = change.uptimeMillis
                                                }
                                            }
                                        }
                                        VirtualMousePart.SCROLL_WHEEL -> {
                                            scrollStick = clampCrossScrollStick(scrollStick + delta, maxStickPx)
                                        }
                                        VirtualMousePart.RIGHT_BUTTON, VirtualMousePart.NONE -> Unit
                                    }
                                }
                            }
                        } finally {
                            releaseLiveDrag()
                            activePart = VirtualMousePart.NONE
                            scrollStick = Offset.Zero
                            draggingLeft = false
                        }
                    }
                },
        ) {
            if (crossMode) {
                FourWayScrollCross(stick = scrollStick, modifier = Modifier.fillMaxSize())
            } else {
                VirtualMouseBody(
                    activePart = activePart,
                    draggingLeft = draggingLeft,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
        if (!crossMode) {
            // Sibling dark dismiss button inside parent bounds (never competes with PALM drag).
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(Color(0xD814171F))
                    .border(1.dp, Color.White.copy(alpha = 0.28f), CircleShape)
                    .semantics {
                        contentDescription = UiText.close_label
                        role = Role.Button
                    }
                    .clickable(role = Role.Button) { onExpandedChange(false) },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Close, null, Modifier.size(15.dp), tint = Color.White)
            }
        }
    }

    // Draw remote arrow cursor ABOVE the mouse body so when the body stops at the bottom/right
    // edge, the arrow pointer stays crisp and visible as it glides down to the taskbar or corner.
    RemoteCursor(cursorView)
}

@Composable
private fun MiniMouseGlyph(modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val padX = w * 0.18f
        val padY = h * 0.08f
        val bodyW = w - padX * 2
        val bodyH = h - padY * 2
        drawRoundRect(
            color = Color.White,
            topLeft = Offset(padX, padY),
            size = Size(bodyW, bodyH),
            cornerRadius = CornerRadius(bodyW * 0.5f, bodyW * 0.5f),
            style = Stroke(width = 1.8.dp.toPx()),
        )
        drawLine(
            color = Color.White,
            start = Offset(w / 2f, padY + bodyH * 0.20f),
            end = Offset(w / 2f, padY + bodyH * 0.42f),
            strokeWidth = 2.dp.toPx(),
            cap = StrokeCap.Round,
        )
    }
}

@Composable
private fun VirtualMouseBody(
    activePart: VirtualMousePart,
    draggingLeft: Boolean,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val corner = CornerRadius(w * 0.44f, w * 0.44f)
        val fill = Color(0xDAE3EAF7)
        val activeFill = Color(0xCC3B82F6)
        val stroke = Color(0xFF8C9BB2)

        // Base frosted translucent mouse body
        drawRoundRect(
            color = fill,
            topLeft = Offset.Zero,
            size = Size(w, h),
            cornerRadius = corner,
        )

        // Active highlights for Left / Right / Palm
        if (activePart == VirtualMousePart.LEFT_BUTTON) {
            drawRoundRect(
                color = if (draggingLeft) Color(0xDD2563EB) else activeFill.copy(alpha = 0.45f),
                topLeft = Offset(2f, 2f),
                size = Size(w * 0.48f, h * 0.44f),
                cornerRadius = CornerRadius(w * 0.40f, w * 0.40f),
            )
        } else if (activePart == VirtualMousePart.RIGHT_BUTTON) {
            drawRoundRect(
                color = activeFill.copy(alpha = 0.45f),
                topLeft = Offset(w * 0.52f, 2f),
                size = Size(w * 0.46f, h * 0.44f),
                cornerRadius = CornerRadius(w * 0.40f, w * 0.40f),
            )
        }

        // Outer border
        drawRoundRect(
            color = stroke,
            topLeft = Offset(1f, 1f),
            size = Size(w - 2f, h - 2f),
            cornerRadius = corner,
            style = Stroke(width = 1.5.dp.toPx()),
        )

        // Horizontal split separating buttons from palm
        val splitY = h * 0.45f
        drawLine(
            color = stroke.copy(alpha = 0.85f),
            start = Offset(2f, splitY),
            end = Offset(w - 2f, splitY),
            strokeWidth = 1.2.dp.toPx(),
        )
        // Vertical center seam between left & right buttons
        drawLine(
            color = stroke.copy(alpha = 0.85f),
            start = Offset(w / 2f, 2f),
            end = Offset(w / 2f, splitY),
            strokeWidth = 1.2.dp.toPx(),
        )

        // Center scroll wheel capsule (▲ / ▼)
        val wheelW = w * 0.24f
        val wheelH = h * 0.31f
        val wheelLeft = (w - wheelW) / 2f
        val wheelTop = h * 0.08f
        drawRoundRect(
            color = Color(0xF0FFFFFF),
            topLeft = Offset(wheelLeft, wheelTop),
            size = Size(wheelW, wheelH),
            cornerRadius = CornerRadius(wheelW / 2f, wheelW / 2f),
        )
        drawRoundRect(
            color = stroke,
            topLeft = Offset(wheelLeft, wheelTop),
            size = Size(wheelW, wheelH),
            cornerRadius = CornerRadius(wheelW / 2f, wheelW / 2f),
            style = Stroke(width = 1.2.dp.toPx()),
        )
        val cx = w / 2f
        val triSize = wheelW * 0.24f
        val upY = wheelTop + wheelH * 0.26f
        val downY = wheelTop + wheelH * 0.74f
        val upTri = Path().apply {
            moveTo(cx, upY - triSize * 0.7f)
            lineTo(cx - triSize, upY + triSize * 0.6f)
            lineTo(cx + triSize, upY + triSize * 0.6f)
            close()
        }
        val downTri = Path().apply {
            moveTo(cx, downY + triSize * 0.7f)
            lineTo(cx - triSize, downY - triSize * 0.6f)
            lineTo(cx + triSize, downY - triSize * 0.6f)
            close()
        }
        drawPath(upTri, Color(0xFF475569))
        drawPath(downTri, Color(0xFF475569))

        // Lower palm double-bar grip pill (`=`)
        val gripW = w * 0.44f
        val gripH = h * 0.16f
        val gripLeft = (w - gripW) / 2f
        val gripTop = h * 0.63f
        drawRoundRect(
            color = if (activePart == VirtualMousePart.PALM) Color(0x443B82F6) else Color(0x3364748B),
            topLeft = Offset(gripLeft, gripTop),
            size = Size(gripW, gripH),
            cornerRadius = CornerRadius(gripH / 2f, gripH / 2f),
        )
        val barInset = gripW * 0.26f
        drawLine(
            color = Color(0xFF475569),
            start = Offset(gripLeft + barInset, gripTop + gripH * 0.38f),
            end = Offset(gripLeft + gripW - barInset, gripTop + gripH * 0.38f),
            strokeWidth = 1.6.dp.toPx(),
            cap = StrokeCap.Round,
        )
        drawLine(
            color = Color(0xFF475569),
            start = Offset(gripLeft + barInset, gripTop + gripH * 0.64f),
            end = Offset(gripLeft + gripW - barInset, gripTop + gripH * 0.64f),
            strokeWidth = 1.6.dp.toPx(),
            cap = StrokeCap.Round,
        )
    }
}

@Composable
private fun FourWayScrollCross(stick: Offset, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val arm = w * 0.30f
        val halfArm = arm / 2f
        val cx = w / 2f
        val cy = h / 2f
        val bg = Color(0xC8141821)
        val border = Color.White.copy(alpha = 0.85f)
        val r = CornerRadius(halfArm, halfArm)

        // Vertical and horizontal translucent dark cross arms
        drawRoundRect(bg, Offset(cx - halfArm, 4f), Size(arm, h - 8f), r)
        drawRoundRect(bg, Offset(4f, cy - halfArm), Size(w - 8f, arm), r)
        drawRoundRect(border, Offset(cx - halfArm, 4f), Size(arm, h - 8f), r, style = Stroke(1.4.dp.toPx()))
        drawRoundRect(border, Offset(4f, cy - halfArm), Size(w - 8f, arm), r, style = Stroke(1.4.dp.toPx()))
        // Refill center intersection cleanly
        drawRect(bg, Offset(cx - halfArm + 2f, cy - halfArm + 2f), Size(arm - 4f, arm - 4f))

        // Glowing blue circular thumb puck
        val maxOffset = (w / 2f - halfArm - 6f).coerceAtLeast(8f)
        val puckCenter = Offset(
            cx + stick.x.coerceIn(-maxOffset, maxOffset),
            cy + stick.y.coerceIn(-maxOffset, maxOffset),
        )
        drawCircle(Color(0x443B82F6), radius = halfArm * 0.86f, center = puckCenter)
        drawCircle(Color(0xFF3B82F6), radius = halfArm * 0.58f, center = puckCenter)
        drawCircle(Color.White, radius = halfArm * 0.58f, center = puckCenter, style = Stroke(1.4.dp.toPx()))
    }
}
