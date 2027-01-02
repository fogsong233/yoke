package fogsong.yoke.ui.screens.surface

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculateCentroidSize
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val LONG_PRESS_RIGHT_CLICK_MS = 420L
private const val DOUBLE_TAP_DRAG_WINDOW_MS = 260L
private const val SCROLL_SEND_INTERVAL_MS = 16L
private const val SCROLL_GAIN = 1.65f

/**
 * Unified silky remote-surface gesture engine (zero mode-switching):
 * - Single tap -> Left click (or Right click if middle modifier box is active), with held Ctrl
 * - Double tap -> Double left click; tap-then-drag -> Left-button drag
 * - Long press (~420ms) -> Right click with haptic feedback
 * - Single-finger drag:
 *   - If left Scroll Mode box is active -> smooth remote scroll
 *   - Otherwise -> silky 1:1 viewport pan (including panning above open IME)
 * - Two-finger parallel drag (up/down/left/right) -> smooth 4-way remote scroll (respecting Ctrl)
 * - Two-finger pinch -> smooth focal-point zoom + pan
 */
internal fun Modifier.remoteSurfaceGestures(
    viewportState: RemoteViewportState,
    modifiers: RemoteModifierState,
    scope: CoroutineScope,
    haptic: HapticFeedback,
    viewportProvider: () -> IntSize,
    remoteProvider: () -> IntSize,
    baseInsetsProvider: () -> ViewportInsets,
    imeInsetProvider: () -> Float,
    rightRailZoomProvider: () -> Float,
    inputProvider: () -> SurfaceInput?,
    inputModeProvider: () -> RemoteInputMode,
    allowRightClickProvider: () -> Boolean,
    supportsLiveDragProvider: () -> Boolean = { false },
    pointerRemoteProvider: () -> Offset,
    onPointerRemoteChange: (Offset) -> Unit,
    onFocusRemote: (Offset) -> Unit,
    onRipple: (Offset, Boolean) -> Unit,
    onViewOnlyTap: () -> Unit,
): Modifier = pointerInput(viewportState, modifiers) {
    var lastTapTimeMs = 0L
    var lastTapViewPos = Offset.Zero

    awaitEachGesture {
        val firstDown = awaitFirstDown(requireUnconsumed = false)
        val viewport = viewportProvider()
        val remote = remoteProvider()
        val baseInsets = baseInsetsProvider()
        val imeInset = imeInsetProvider()
        val rightRailZoom = rightRailZoomProvider()
        val initialBounds = viewportState.bounds(viewport, remote, baseInsets, imeInset, rightRailZoom)
        val startMapping = SurfaceMapping(initialBounds, remote)
        val input = inputProvider()
        val pointerMode = input != null && inputModeProvider() == RemoteInputMode.POINTER
        val startRemote = if (pointerMode) pointerRemoteProvider() else startMapping.toRemote(firstDown.position)

        val nearLastTap = input != null &&
            (firstDown.uptimeMillis - lastTapTimeMs) <= DOUBLE_TAP_DRAG_WINDOW_MS &&
            (firstDown.position - lastTapViewPos).getDistance() <= viewConfiguration.touchSlop * 2.6f

        var multiTouch = false
        var twoFingerKind = TwoFingerGestureKind.UNDECIDED
        var activePairIds: List<PointerId> = emptyList()
        var pairStartPositions: Map<PointerId, Offset> = emptyMap()
        var initialSpan = 0f
        var initialCentroid = Offset.Zero
        var twoFingerAnchorRemote: Offset? = null
        var singleDragging = false
        var dragAsRemoteSwipe = false
        var dragAsRemoteScroll = false
        var dragAsPointerMove = false
        var liveDragActive = false
        var liveDragInput: SurfaceInput? = null
        var lastDragRemote: Offset? = null
        var longPressFired = false
        var pendingScroll = Offset.Zero
        var lastScrollSentMs = firstDown.uptimeMillis
        var lastPointerMoveSentMs = firstDown.uptimeMillis

        fun releaseLiveDrag(target: Offset? = null) {
            if (!liveDragActive) return
            liveDragActive = false
            val sender = liveDragInput
            liveDragInput = null
            sender?.up(target ?: lastDragRemote, "left")
        }

        // Long-press right-click timer (fires live at 420ms without waiting for lift)
        var longPressJob: Job? = if (input != null && allowRightClickProvider() && startRemote != null && !nearLastTap && !modifiers.scrollModeActive) {
            scope.launch {
                delay(LONG_PRESS_RIGHT_CLICK_MS)
                val liveInput = inputProvider() ?: return@launch
                val targetRemote = if (pointerMode) pointerRemoteProvider() else startRemote
                if (liveInput.click(targetRemote, right = true, modifiers = modifiers.activeModifiers)) {
                    longPressFired = true
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    modifiers.markCtrlUsed()
                    val rippleView = if (pointerMode) startMapping.toView(targetRemote) else firstDown.position
                    onFocusRemote(targetRemote)
                    onRipple(rippleView, true)
                }
            }
        } else null

        fun cancelLongPress() {
            longPressJob?.cancel()
            longPressJob = null
        }

        try {
            while (true) {
                val event = awaitPointerEvent()
                val pressedChanges = event.changes.filter { it.pressed }
                val activeCount = pressedChanges.size
                val now = event.changes.firstOrNull()?.uptimeMillis ?: firstDown.uptimeMillis

                if (activeCount == 0) {
                    cancelLongPress()
                    val upChange = event.changes.firstOrNull { it.id == firstDown.id } ?: event.changes.firstOrNull()
                    // Ignore cancelled gestures (ACTION_CANCEL delivers consumed up events).
                    val cleanUp = upChange != null && upChange.changedToUp()
                    val liveInput = inputProvider()
                    if (multiTouch) {
                        if (cleanUp && twoFingerKind == TwoFingerGestureKind.TWO_FINGER_SCROLL &&
                            pendingScroll != Offset.Zero && liveInput != null && twoFingerAnchorRemote != null
                        ) {
                            modifiers.markCtrlUsed()
                            liveInput.scroll(twoFingerAnchorRemote!!, -pendingScroll * SCROLL_GAIN, modifiers.activeModifiers)
                        }
                    } else if (!longPressFired && cleanUp) {
                        if (singleDragging) {
                            if (dragAsRemoteScroll && pendingScroll != Offset.Zero && liveInput != null && startRemote != null) {
                                modifiers.markScrollUsed()
                                modifiers.markCtrlUsed()
                                liveInput.scroll(startRemote, -pendingScroll * SCROLL_GAIN, modifiers.activeModifiers)
                            } else if (dragAsPointerMove && liveInput != null) {
                                val currentPtr = pointerRemoteProvider()
                                liveInput.move(currentPtr)
                                onFocusRemote(currentPtr)
                            } else if (dragAsRemoteSwipe && startRemote != null) {
                                val currentBounds = viewportState.bounds(
                                    viewportProvider(), remoteProvider(), baseInsetsProvider(),
                                    imeInsetProvider(), rightRailZoomProvider(),
                                )
                                val endRemote = if (pointerMode) {
                                    pointerRemoteProvider()
                                } else {
                                    SurfaceMapping(currentBounds, remoteProvider())
                                        .toRemote(upChange.position, clamp = true)
                                }
                                if (liveDragActive) {
                                    releaseLiveDrag(endRemote ?: lastDragRemote)
                                    (endRemote ?: lastDragRemote)?.let(onFocusRemote)
                                } else if (liveInput != null && endRemote != null) {
                                    modifiers.markCtrlUsed()
                                    if (liveInput.drag(
                                            startRemote,
                                            endRemote,
                                            now - firstDown.uptimeMillis,
                                            modifiers.activeModifiers,
                                        )
                                    ) {
                                        onFocusRemote(endRemote)
                                    }
                                }
                            }
                        } else {
                            // Crisp tap!
                            upChange.consume()
                            val curBounds = viewportState.bounds(
                                viewportProvider(), remoteProvider(), baseInsetsProvider(),
                                imeInsetProvider(), rightRailZoomProvider(),
                            )
                            val mapping = SurfaceMapping(curBounds, remoteProvider())
                            val tapRemote = if (pointerMode) pointerRemoteProvider() else mapping.toRemote(upChange.position)
                            val ripplePos = if (pointerMode && tapRemote != null) mapping.toView(tapRemote) else upChange.position
                            if (liveInput != null && tapRemote != null) {
                                val right = allowRightClickProvider() && modifiers.rightClickActive
                                val activeMods = if (allowRightClickProvider()) modifiers.activeModifiers else emptySet()
                                if (liveInput.click(tapRemote, right = right, modifiers = activeMods)) {
                                    modifiers.consumeClickRight()
                                    onFocusRemote(tapRemote)
                                    onRipple(ripplePos, right)
                                    if (!right) {
                                        lastTapTimeMs = now
                                        lastTapViewPos = upChange.position
                                    }
                                }
                            } else if (liveInput == null) {
                                onViewOnlyTap()
                            }
                        }
                    }
                    break
                }

                if (activeCount >= 2) {
                    cancelLongPress()
                    releaseLiveDrag()
                    val centroid = event.calculateCentroid(useCurrent = true)
                    val span = event.calculateCentroidSize(useCurrent = true)
                    val currentPair = pressedChanges.take(2)
                    val currentIds = currentPair.map { it.id }
                    if (!multiTouch || (twoFingerKind == TwoFingerGestureKind.UNDECIDED && currentIds != activePairIds)) {
                        multiTouch = true
                        twoFingerKind = TwoFingerGestureKind.UNDECIDED
                        activePairIds = currentIds
                        pairStartPositions = currentPair.associate { it.id to it.position }
                        initialSpan = span.coerceAtLeast(1f)
                        initialCentroid = centroid
                        val curBounds = viewportState.bounds(
                            viewportProvider(), remoteProvider(), baseInsetsProvider(),
                            imeInsetProvider(), rightRailZoomProvider(),
                        )
                        twoFingerAnchorRemote = SurfaceMapping(curBounds, remoteProvider())
                            .toRemote(centroid, clamp = true)
                        pendingScroll = Offset.Zero
                        lastScrollSentMs = now
                    } else {
                        val centroidDelta = event.calculatePan()
                        val zoomDelta = event.calculateZoom()
                        if (twoFingerKind == TwoFingerGestureKind.UNDECIDED) {
                            val liveInput = inputProvider()
                            val p0 = currentPair.getOrNull(0)
                            val p1 = currentPair.getOrNull(1)
                            val f1Travel = if (p0 != null) p0.position - (pairStartPositions[p0.id] ?: p0.position) else Offset.Zero
                            val f2Travel = if (p1 != null) p1.position - (pairStartPositions[p1.id] ?: p1.position) else Offset.Zero
                            twoFingerKind = classifyTwoFingerGesture(
                                initialSpan = initialSpan,
                                currentSpan = span,
                                centroidTravel = (centroid - initialCentroid).getDistance(),
                                touchSlop = viewConfiguration.touchSlop,
                                canScroll = liveInput != null && twoFingerAnchorRemote != null,
                                finger1Travel = f1Travel,
                                finger2Travel = f2Travel,
                            )
                        }
                        when (twoFingerKind) {
                            TwoFingerGestureKind.TWO_FINGER_SCROLL -> {
                                event.changes.forEach { it.consume() }
                                val liveInput = inputProvider()
                                pendingScroll += centroidDelta
                                if (now - lastScrollSentMs >= SCROLL_SEND_INTERVAL_MS &&
                                    pendingScroll != Offset.Zero && liveInput != null && twoFingerAnchorRemote != null
                                ) {
                                    modifiers.markCtrlUsed()
                                    liveInput.scroll(
                                        twoFingerAnchorRemote!!,
                                        -pendingScroll * SCROLL_GAIN,
                                        modifiers.activeModifiers,
                                    )
                                    pendingScroll = Offset.Zero
                                    lastScrollSentMs = now
                                }
                            }
                            TwoFingerGestureKind.PINCH_ZOOM -> {
                                event.changes.forEach { it.consume() }
                                // Opposing-direction two-finger gesture performs pure focal zoom;
                                // single-finger drag owns screen panning so two fingers never drag the viewport.
                                viewportState.applyTransform(
                                    viewport = viewportProvider(),
                                    remote = remoteProvider(),
                                    baseInsets = baseInsetsProvider(),
                                    imeInsetPx = imeInsetProvider(),
                                    rightRailPxWhenZoomed = rightRailZoomProvider(),
                                    centroid = initialCentroid,
                                    zoomFactor = zoomDelta,
                                    panDelta = Offset.Zero,
                                )
                            }
                            TwoFingerGestureKind.UNDECIDED -> {
                                event.changes.forEach { it.consume() }
                            }
                        }
                    }
                    continue
                }

                // Single pointer remaining
                if (multiTouch) {
                    // Never turn lifting the second finger into a single-finger drag or tap.
                    event.changes.forEach { it.consume() }
                    continue
                }
                val change = pressedChanges.first()
                if (change.id != firstDown.id) continue
                if (longPressFired) {
                    change.consume()
                    continue
                }
                val delta = change.position - change.previousPosition
                if (!singleDragging) {
                    val dist = (change.position - firstDown.position).getDistance()
                    if (dist >= viewConfiguration.touchSlop) {
                        cancelLongPress()
                        singleDragging = true
                        dragAsRemoteScroll = input != null && modifiers.scrollModeActive && startRemote != null
                        dragAsRemoteSwipe = !dragAsRemoteScroll && nearLastTap && startRemote != null
                        dragAsPointerMove = !dragAsRemoteScroll && !dragAsRemoteSwipe && pointerMode
                        val initialTravel = change.position - firstDown.position
                        if (dragAsRemoteScroll) {
                            modifiers.markScrollUsed()
                            pendingScroll = initialTravel
                            lastScrollSentMs = now
                        } else if (dragAsPointerMove || (dragAsRemoteSwipe && pointerMode)) {
                            val curBounds = viewportState.bounds(
                                viewportProvider(), remoteProvider(), baseInsetsProvider(),
                                imeInsetProvider(), rightRailZoomProvider(),
                            )
                            val mapping = SurfaceMapping(curBounds, remoteProvider())
                            val nextView = mapping.toView(pointerRemoteProvider()) + initialTravel
                            mapping.toRemote(nextView, clamp = true)?.let { nextRemote ->
                                onPointerRemoteChange(nextRemote)
                                if (dragAsPointerMove) {
                                    input?.move(nextRemote)
                                } else if (dragAsRemoteSwipe && supportsLiveDragProvider() && input != null && startRemote != null) {
                                    modifiers.markCtrlUsed()
                                    if (input.down(startRemote, "left", modifiers.activeModifiers)) {
                                        liveDragActive = true
                                        liveDragInput = input
                                        lastDragRemote = nextRemote
                                        input.move(nextRemote)
                                    }
                                }
                                lastPointerMoveSentMs = now
                            }
                        } else if (dragAsRemoteSwipe) {
                            if (supportsLiveDragProvider() && input != null && startRemote != null) {
                                modifiers.markCtrlUsed()
                                if (input.down(startRemote, "left", modifiers.activeModifiers)) {
                                    liveDragActive = true
                                    liveDragInput = input
                                    lastDragRemote = startRemote
                                    lastPointerMoveSentMs = now
                                }
                            }
                        } else {
                            // Apply the initial slop travel smoothly so panning feels instant.
                            viewportState.applyTransform(
                                viewport = viewportProvider(),
                                remote = remoteProvider(),
                                baseInsets = baseInsetsProvider(),
                                imeInsetPx = imeInsetProvider(),
                                rightRailPxWhenZoomed = rightRailZoomProvider(),
                                centroid = change.position,
                                zoomFactor = 1f,
                                panDelta = initialTravel,
                            )
                        }
                        change.consume()
                    }
                } else if (delta != Offset.Zero) {
                    change.consume()
                    if (dragAsRemoteScroll && input != null && startRemote != null) {
                        pendingScroll += delta
                        if (now - lastScrollSentMs >= SCROLL_SEND_INTERVAL_MS && pendingScroll != Offset.Zero) {
                            modifiers.markScrollUsed()
                            modifiers.markCtrlUsed()
                            input.scroll(startRemote, -pendingScroll * SCROLL_GAIN, modifiers.activeModifiers)
                            pendingScroll = Offset.Zero
                            lastScrollSentMs = now
                        }
                    } else if (dragAsPointerMove || (dragAsRemoteSwipe && pointerMode)) {
                        val curBounds = viewportState.bounds(
                            viewportProvider(), remoteProvider(), baseInsetsProvider(),
                            imeInsetProvider(), rightRailZoomProvider(),
                        )
                        val mapping = SurfaceMapping(curBounds, remoteProvider())
                        val nextView = mapping.toView(pointerRemoteProvider()) + delta
                        mapping.toRemote(nextView, clamp = true)?.let { nextRemote ->
                            onPointerRemoteChange(nextRemote)
                            if ((dragAsPointerMove || liveDragActive) && now - lastPointerMoveSentMs >= SCROLL_SEND_INTERVAL_MS) {
                                val sender = if (liveDragActive) liveDragInput else input
                                sender?.move(nextRemote)
                                if (liveDragActive) lastDragRemote = nextRemote
                                lastPointerMoveSentMs = now
                            }
                        }
                    } else if (dragAsRemoteSwipe) {
                        if (liveDragActive && now - lastPointerMoveSentMs >= SCROLL_SEND_INTERVAL_MS) {
                            val curBounds = viewportState.bounds(
                                viewportProvider(), remoteProvider(), baseInsetsProvider(),
                                imeInsetProvider(), rightRailZoomProvider(),
                            )
                            SurfaceMapping(curBounds, remoteProvider()).toRemote(change.position, clamp = true)?.let { nextRemote ->
                                liveDragInput?.move(nextRemote)
                                lastDragRemote = nextRemote
                                lastPointerMoveSentMs = now
                            }
                        }
                    } else {
                        viewportState.applyTransform(
                            viewport = viewportProvider(),
                            remote = remoteProvider(),
                            baseInsets = baseInsetsProvider(),
                            imeInsetPx = imeInsetProvider(),
                            rightRailPxWhenZoomed = rightRailZoomProvider(),
                            centroid = change.position,
                            zoomFactor = 1f,
                            panDelta = delta,
                        )
                    }
                }
            }
        } finally {
            cancelLongPress()
            releaseLiveDrag()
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
internal fun TouchRippleOverlay(ripple: TouchRipple?) {
    if (ripple == null) return
    val progress = remember(ripple.id) { Animatable(0f) }
    LaunchedEffect(ripple.id) {
        progress.snapTo(0f)
        progress.animateTo(1f, animationSpec = tween(280))
    }
    val t = progress.value
    if (t >= 1f) return
    val baseColor = if (ripple.rightClick) Color(0xFF60A5FA) else Color.White
    Canvas(Modifier.fillMaxSize()) {
        val radius = (8.dp + 18.dp * t).toPx()
        val alpha = (1f - t) * 0.72f
        drawCircle(
            color = baseColor.copy(alpha = alpha * 0.28f),
            radius = radius,
            center = ripple.viewPos,
        )
        drawCircle(
            color = baseColor.copy(alpha = alpha),
            radius = radius,
            center = ripple.viewPos,
            style = Stroke(width = 1.8.dp.toPx()),
        )
    }
}
