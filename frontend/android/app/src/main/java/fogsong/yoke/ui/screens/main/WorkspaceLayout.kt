package fogsong.yoke.ui.screens.main

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.dp
import fogsong.yoke.app.MainRoute
import fogsong.yoke.ui.screens.drawer.BloomDrawer
import fogsong.yoke.ui.screens.drawer.BloomDrawerState
import fogsong.yoke.ui.screens.drawer.RightEdgeGestureAxis
import fogsong.yoke.ui.screens.drawer.RotaryDrawerController
import fogsong.yoke.ui.screens.drawer.classifyRightEdgeGesture
import fogsong.yoke.ui.screens.stage.DualStageFace
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import fogsong.yoke.ui.screens.stage.StageSide
import fogsong.yoke.ui.screens.stage.StageTouchCoordinator
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.launch

private const val HANDLE = 16f
private const val MIN_CHAT = 344f
private const val MIN_LEFT = 248f
private const val MIN_RIGHT = 292f
private const val TWO = MIN_CHAT + MIN_RIGHT + HANDLE
private const val THREE = TWO + MIN_LEFT + HANDLE
private const val TABLET_THREE_MIN = 840f
private const val MIN_TABLET_HEIGHT = 500f

internal fun isTabletWorkspace(widthDp: Float, heightDp: Float): Boolean =
    widthDp >= TWO && heightDp >= MIN_TABLET_HEIGHT

internal data class PaneWidths(val left: Float, val right: Float, val maxLeft: Float, val maxRight: Float)

internal fun paneWidths(width: Float, leftRatio: Float, rightRatio: Float, pinned: Boolean): PaneWidths {
    // Reserve room for the inspector before it opens so the drawer stays still.
    val maxLeft = minOf(
        460f,
        width - MIN_CHAT - HANDLE - if (width >= THREE) MIN_RIGHT + HANDLE else 0f,
    ).coerceAtLeast(MIN_LEFT)
    val left = (leftRatio * width).coerceIn(MIN_LEFT, maxLeft)
    val maxRight = (width - MIN_CHAT - HANDLE - if (width >= THREE && pinned) left + HANDLE else 0f)
        .coerceAtLeast(MIN_RIGHT)
    return PaneWidths(left, (rightRatio * width).coerceIn(MIN_RIGHT, maxRight), maxLeft, maxRight)
}

internal fun dualStageWidths(width: Float, leftRatio: Float, stageRatio: Float, showLeft: Boolean): PaneWidths {
    if (width >= THREE) return paneWidths(width, leftRatio, stageRatio, showLeft)
    val minLeft = 228f
    val minChat = 288f
    val minStage = 264f
    val maxLeft = minOf(380f, width - minChat - HANDLE - if (width >= TABLET_THREE_MIN) minStage + HANDLE else 0f)
        .coerceAtLeast(minLeft)
    val left = (leftRatio * width).coerceIn(minLeft, maxLeft)
    val avail = width - if (showLeft) left + HANDLE else 0f
    val maxStage = (avail - minChat - HANDLE).coerceAtLeast(minStage)
    return PaneWidths(left, (stageRatio * avail).coerceIn(minStage, maxStage), maxLeft, maxStage)
}

/**
 * Legacy route-based layout preserved for existing unit/render tests.
 */
@Composable
internal fun WorkspaceLayout(
    route: MainRoute,
    drawerState: BloomDrawerState,
    gesturesEnabled: Boolean,
    closePanel: () -> Unit,
    drawerContent: @Composable (close: () -> Unit) -> Unit,
    content: @Composable (route: MainRoute, toggle: () -> Unit, primary: Boolean) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val prefs = remember(context) { context.getSharedPreferences("workspace-panes", Context.MODE_PRIVATE) }
    var pinned by rememberSaveable { mutableStateOf(true) }
    var left by rememberSaveable { mutableFloatStateOf(prefs.getFloat("left", .255f)) }
    var right by rememberSaveable { mutableFloatStateOf(prefs.getFloat("right", .335f)) }
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .background(LocalBloomColors.current.bg)
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
    ) {
        val width = maxWidth.value
        if (!isTabletWorkspace(width, maxHeight.value)) {
            BloomDrawer(drawerState, gesturesEnabled, drawerContent = {
                drawerContent { scope.launch { drawerState.close() } }
            }) {
                content(route, { scope.launch { drawerState.open() } }, true)
            }
            return@BoxWithConstraints
        }
        LaunchedEffect(Unit) { drawerState.close() }
        val panel = route.takeIf { it is MainRoute.Files || it is MainRoute.Board || it is MainRoute.PluginView }
        val surfaces = route == MainRoute.Surfaces
        val showLeft = !surfaces && pinned && (panel == null || width >= THREE)
        val sizes = paneWidths(width, left, right, pinned)
        // Keep the outgoing panel mounted until its edge has finished sliding out.
        var last by remember { mutableStateOf(panel) }
        if (panel != null) SideEffect { last = panel }
        Row(Modifier.fillMaxSize()) {
            AnimatedVisibility(
                showLeft,
                enter = expandHorizontally(tween(320, easing = BloomEase), Alignment.End),
                exit = shrinkHorizontally(tween(280, easing = BloomEase), Alignment.End),
            ) {
                Row {
                    Box(Modifier.width(sizes.left.dp).fillMaxHeight().clipToBounds()) {
                        drawerContent { pinned = false }
                    }
                    PaneHandle(sizes.left, MIN_LEFT, sizes.maxLeft, 1f, { left = it / width }) {
                        prefs.edit().putFloat("left", left).apply()
                    }
                }
            }
            Box(Modifier.weight(1f).fillMaxHeight().clipToBounds()) {
                content(
                    if (surfaces) route else MainRoute.Chat,
                    {
                        if (panel != null && width < THREE) {
                            pinned = true
                            closePanel()
                        } else pinned = !pinned
                    },
                    true,
                )
            }
            AnimatedVisibility(
                panel != null,
                enter = expandHorizontally(tween(340, easing = BloomEase), Alignment.Start),
                exit = shrinkHorizontally(tween(280, easing = BloomEase), Alignment.Start),
            ) {
                Row {
                    PaneHandle(sizes.right, MIN_RIGHT, sizes.maxRight, -1f, { right = it / width }) {
                        prefs.edit().putFloat("right", right).apply()
                    }
                    Box(Modifier.width(sizes.right.dp).fillMaxHeight().clipToBounds()) {
                        (panel ?: last)?.let { content(it, closePanel, false) }
                    }
                }
            }
        }
    }
}

/**
 * Equal-citizen Dual Stage layout for both Phone (`< TWO`) and Tablet (`>= TWO` / `>= 840dp`):
 * - Uses [movableContentOf] for both Chat and Stage so WebViews and scroll positions are NEVER
 *   destroyed or recreated on mobile page swipes, `⇄` side swaps, or tablet maximize/restore.
 * - Phone: left/right peer horizontal pager (`Chat ⇄ Stage`) with persistent `StageSide` order,
 *   plus rotary-wheel `BloomDrawer` on rightward swipe from the left face.
 * - Tablet: persistent collapsible/resizable 5-mode rotary drawer on the left (right-edge handle
 *   supports vertical rotary wheel strictly mutually exclusive with horizontal resize) + resizable,
 *   swappable `Chat ⇄ Stage` dual panes on the right.
 */
@Composable
internal fun DualStageWorkspaceLayout(
    hasStage: Boolean,
    standalone: Boolean,
    stageSide: StageSide,
    stageMaximized: Boolean,
    mobileFace: DualStageFace,
    onMobileFaceChange: (DualStageFace) -> Unit,
    drawerState: BloomDrawerState,
    rotaryController: RotaryDrawerController,
    gesturesEnabled: Boolean,
    drawerContent: @Composable (close: () -> Unit, isTablet: Boolean) -> Unit,
    chatContent: @Composable (openDrawer: () -> Unit, isTablet: Boolean) -> Unit,
    stageContent: @Composable (openDrawer: () -> Unit, isTablet: Boolean, headerSwipeModifier: Modifier) -> Unit,
    snackbarOverlay: @Composable () -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val prefs = remember(context) { context.getSharedPreferences("workspace-panes", Context.MODE_PRIVATE) }
    var pinned by rememberSaveable { mutableStateOf(true) }
    var leftRatio by rememberSaveable { mutableFloatStateOf(prefs.getFloat("left", .255f)) }
    var stageRatio by rememberSaveable { mutableFloatStateOf(prefs.getFloat("stage_split", .44f)) }
    val touchCoordinator = remember { StageTouchCoordinator() }

    // Keep latest lambdas for movableContentOf slots without invalidating their identity.
    val latestChat by rememberUpdatedState(chatContent)
    val latestStage by rememberUpdatedState(stageContent)
    val latestDrawer by rememberUpdatedState(drawerContent)

    val chatSlot = remember {
        movableContentOf<() -> Unit, Boolean> { openDrawer, isTablet ->
            latestChat(openDrawer, isTablet)
        }
    }
    val stageSlot = remember {
        movableContentOf<() -> Unit, Boolean, Modifier> { openDrawer, isTablet, headerGesture ->
            latestStage(openDrawer, isTablet, headerGesture)
        }
    }
    val drawerSlot = remember {
        movableContentOf<() -> Unit, Boolean> { close, isTablet ->
            latestDrawer(close, isTablet)
        }
    }

    CompositionLocalProvider(LocalStageTouchCoordinator provides touchCoordinator) {
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .background(LocalBloomColors.current.bg)
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
        ) {
            val width = maxWidth.value
            val isTablet = isTabletWorkspace(width, maxHeight.value)

            if (!isTablet) {
                val leftFace = if (stageSide == StageSide.RIGHT) DualStageFace.CHAT else DualStageFace.STAGE
                val rightFace = if (stageSide == StageSide.RIGHT) DualStageFace.STAGE else DualStageFace.CHAT
                val canDualPage = hasStage && !standalone
                val activeFace = when {
                    standalone -> DualStageFace.STAGE
                    !canDualPage -> DualStageFace.CHAT
                    else -> mobileFace
                }
                val onLeftFace = standalone || !canDualPage || activeFace == leftFace

                BackHandler(enabled = canDualPage && activeFace == rightFace && drawerState.fraction == 0f) {
                    onMobileFaceChange(leftFace)
                }

                BloomDrawer(
                    drawerState = drawerState,
                    gesturesEnabled = gesturesEnabled && onLeftFace,
                    rotaryController = rotaryController,
                    drawerContent = {
                        drawerSlot({ scope.launch { drawerState.close() } }, false)
                    },
                ) {
                    Box(Modifier.fillMaxSize()) {
                        if (standalone) {
                            stageSlot({ scope.launch { drawerState.open() } }, false, Modifier)
                        } else if (!canDualPage) {
                            chatSlot({ scope.launch { drawerState.open() } }, false)
                        } else {
                            MobileDualStagePager(
                                stageSide = stageSide,
                                activeFace = activeFace,
                                gesturesEnabled = gesturesEnabled && drawerState.fraction == 0f,
                                onFaceChange = onMobileFaceChange,
                                chatPage = {
                                    chatSlot({ scope.launch { drawerState.open() } }, false)
                                },
                                stagePage = { headerSwipeModifier ->
                                    stageSlot({ scope.launch { drawerState.open() } }, false, headerSwipeModifier)
                                },
                            )
                        }
                        snackbarOverlay()
                    }
                }
                return@BoxWithConstraints
            }

            // Tablet / Wide layout (>= TWO; full 3-pane >= 840dp)
            LaunchedEffect(Unit) { drawerState.close() }
            val showStage = standalone || hasStage
            val showChat = !standalone && !(showStage && stageMaximized)
            val allowThreePane = width >= TABLET_THREE_MIN
            val showLeft = pinned && (!showStage || !showChat || allowThreePane)
            val sizes = dualStageWidths(width, leftRatio, stageRatio, showLeft)
            val toggleDrawer: () -> Unit = { pinned = !pinned }

            Box(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxSize()) {
                    AnimatedVisibility(
                        visible = showLeft,
                        enter = expandHorizontally(tween(320, easing = BloomEase), Alignment.End),
                        exit = shrinkHorizontally(tween(280, easing = BloomEase), Alignment.End),
                    ) {
                        Row {
                            val edgeDensity = LocalDensity.current
                            val leftEdgePx = with(edgeDensity) { 16.dp.toPx() }
                            val leftWidthPx = with(edgeDensity) { sizes.left.dp.toPx() }
                            Box(
                                Modifier
                                    .width(sizes.left.dp)
                                    .fillMaxHeight()
                                    .clipToBounds()
                                    .pointerInput(rotaryController, leftWidthPx, leftEdgePx) {
                                        awaitEachGesture {
                                            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                                            if (down.position.x < leftWidthPx - leftEdgePx) return@awaitEachGesture
                                            val lockSlop = minOf(viewConfiguration.touchSlop, with(edgeDensity) { 7.dp.toPx() })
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
                                                        if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL) {
                                                            val vyDp = -tracker.calculateVelocity().y / edgeDensity.density
                                                            rotaryController.endWheelDrag(vyDp)
                                                            change.consume()
                                                        }
                                                        break
                                                    }
                                                    val delta = change.positionChange()
                                                    tracker.addPosition(change.uptimeMillis, change.position)
                                                    if (axis == RightEdgeGestureAxis.UNDECIDED) {
                                                        totalDx += delta.x
                                                        totalDy += delta.y
                                                        axis = classifyRightEdgeGesture(totalDx, totalDy, lockSlop, wheelEnabled = true)
                                                        if (axis == RightEdgeGestureAxis.HORIZONTAL_CLOSE) break
                                                        if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL) {
                                                            change.consume()
                                                            rotaryController.startWheelDrag()
                                                            val excessDy = totalDy - sign(totalDy) * lockSlop
                                                            if (abs(excessDy) > 0.1f) {
                                                                rotaryController.onWheelDragDelta(-excessDy / edgeDensity.density)
                                                            }
                                                        }
                                                    } else if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL) {
                                                        change.consume()
                                                        if (delta.y != 0f) {
                                                            rotaryController.onWheelDragDelta(-delta.y / edgeDensity.density)
                                                        }
                                                    }
                                                }
                                            } finally {
                                                if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL && rotaryController.wheelActive) {
                                                    rotaryController.cancelWheelDrag()
                                                }
                                            }
                                        }
                                    },
                            ) {
                                drawerSlot({ pinned = false }, true)
                            }
                            RotaryPaneHandle(
                                value = sizes.left,
                                minimum = if (width >= THREE) MIN_LEFT else 228f,
                                maximum = sizes.maxLeft,
                                direction = 1f,
                                rotaryController = rotaryController,
                                resize = { leftRatio = it / width },
                                save = { prefs.edit().putFloat("left", leftRatio).apply() },
                            )
                        }
                    }

                    // Right dual-stage area
                    Box(Modifier.weight(1f).fillMaxHeight().clipToBounds()) {
                        val rightAreaWidth = (width - if (showLeft) sizes.left + HANDLE else 0f).coerceAtLeast(320f)
                        when {
                            !showStage -> {
                                // Single centered comfortable reading column when all stage tabs are closed.
                                Box(
                                    modifier = Modifier.fillMaxSize().background(LocalBloomColors.current.bg),
                                    contentAlignment = Alignment.TopCenter,
                                ) {
                                    Box(Modifier.widthIn(max = 920.dp).fillMaxSize()) {
                                        chatSlot(toggleDrawer, true)
                                    }
                                }
                            }
                            !showChat -> {
                                // Standalone view or maximized Stage fills the entire right area.
                                stageSlot(toggleDrawer, true, Modifier)
                            }
                            stageSide == StageSide.RIGHT -> {
                                Row(Modifier.fillMaxSize()) {
                                    Box(Modifier.weight(1f).fillMaxHeight().clipToBounds()) {
                                        chatSlot(toggleDrawer, true)
                                    }
                                    PaneHandle(
                                        value = sizes.right,
                                        minimum = if (width >= THREE) MIN_RIGHT else 264f,
                                        maximum = sizes.maxRight,
                                        direction = -1f,
                                        resize = { stageRatio = (it / rightAreaWidth).coerceIn(0.25f, 0.72f) },
                                        save = { prefs.edit().putFloat("stage_split", stageRatio).apply() },
                                    )
                                    Box(Modifier.width(sizes.right.dp).fillMaxHeight().clipToBounds()) {
                                        stageSlot(toggleDrawer, true, Modifier)
                                    }
                                }
                            }
                            else -> {
                                // Swapped: Stage on the left primary spot, Chat on the right copilot spot.
                                Row(Modifier.fillMaxSize()) {
                                    Box(Modifier.width(sizes.right.dp).fillMaxHeight().clipToBounds()) {
                                        stageSlot(toggleDrawer, true, Modifier)
                                    }
                                    PaneHandle(
                                        value = sizes.right,
                                        minimum = if (width >= THREE) MIN_RIGHT else 264f,
                                        maximum = sizes.maxRight,
                                        direction = 1f,
                                        resize = { stageRatio = (it / rightAreaWidth).coerceIn(0.25f, 0.72f) },
                                        save = { prefs.edit().putFloat("stage_split", stageRatio).apply() },
                                    )
                                    Box(Modifier.weight(1f).fillMaxHeight().clipToBounds()) {
                                        chatSlot(toggleDrawer, true)
                                    }
                                }
                            }
                        }
                    }
                }
                snackbarOverlay()
            }
        }
    }
}

@Composable
private fun MobileDualStagePager(
    stageSide: StageSide,
    activeFace: DualStageFace,
    gesturesEnabled: Boolean,
    onFaceChange: (DualStageFace) -> Unit,
    chatPage: @Composable () -> Unit,
    stagePage: @Composable (headerSwipeModifier: Modifier) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val touchCoordinator = LocalStageTouchCoordinator.current
    val leftFace = if (stageSide == StageSide.RIGHT) DualStageFace.CHAT else DualStageFace.STAGE
    val rightFace = if (stageSide == StageSide.RIGHT) DualStageFace.STAGE else DualStageFace.CHAT
    val targetOffset = if (activeFace == rightFace) 1f else 0f

    val offset = remember { Animatable(targetOffset) }
    var dragging by remember { mutableStateOf(false) }
    var liveDragOffset by remember { mutableFloatStateOf(targetOffset) }
    var settledStageSide by remember { mutableStateOf(stageSide) }
    val sideJustFlipped = settledStageSide != stageSide

    LaunchedEffect(stageSide, targetOffset) {
        if (settledStageSide != stageSide) {
            settledStageSide = stageSide
            liveDragOffset = targetOffset
            offset.snapTo(targetOffset)
        } else if (!dragging && abs(offset.value - targetOffset) > 0.001f) {
            offset.animateTo(
                targetValue = targetOffset,
                animationSpec = spring(dampingRatio = 0.86f, stiffness = 520f),
            )
        }
    }

    val latestActiveFace by rememberUpdatedState(activeFace)
    val latestLeftFace by rememberUpdatedState(leftFace)
    val latestRightFace by rememberUpdatedState(rightFace)
    val latestOnFaceChange by rememberUpdatedState(onFaceChange)

    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
        val widthPx = with(density) { maxWidth.toPx().coerceAtLeast(1f) }
        val edgePx = with(density) { 44.dp.toPx() }
        val flickPxPerSec = with(density) { 420.dp.toPx() }

        fun finishDrag(finalOffset: Float, vx: Float) {
            dragging = false
            val goRight = when {
                vx < -flickPxPerSec -> true
                vx > flickPxPerSec -> false
                else -> finalOffset >= 0.38f
            }
            val destFace = if (goRight) latestRightFace else latestLeftFace
            latestOnFaceChange(destFace)
            scope.launch {
                offset.snapTo(finalOffset)
                offset.animateTo(
                    targetValue = if (goRight) 1f else 0f,
                    animationSpec = spring(dampingRatio = 0.86f, stiffness = 520f),
                )
            }
        }

        fun cancelDrag() {
            if (!dragging) return
            val cur = liveDragOffset
            dragging = false
            val target = if (latestActiveFace == latestRightFace) 1f else 0f
            scope.launch {
                offset.snapTo(cur)
                offset.animateTo(target, spring(dampingRatio = 0.86f, stiffness = 520f))
            }
        }

        // 1. Stage header Initial-pass horizontal swipe (always works across tabs & controls on non-WebView tabs too)
        val headerSwipeModifier = Modifier.pointerInput("stage_header_initial", gesturesEnabled, widthPx) {
            if (!gesturesEnabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val slop = viewConfiguration.touchSlop
                val tracker = VelocityTracker()
                tracker.addPosition(down.uptimeMillis, down.position)
                var totalDx = 0f
                var totalDy = 0f
                var locked = false
                try {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (locked) {
                                change.consume()
                                finishDrag(liveDragOffset, tracker.calculateVelocity().x)
                            }
                            break
                        }
                        if (!locked && change.isConsumed) break
                        val delta = change.positionChange()
                        tracker.addPosition(change.uptimeMillis, change.position)
                        if (!locked) {
                            totalDx += delta.x
                            totalDy += delta.y
                            if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                            val onLeft = latestActiveFace == latestLeftFace
                            if (onLeft && totalDx > slop) break
                            if (!onLeft && totalDx < -slop) break
                            val validDir = (onLeft && totalDx < -slop) || (!onLeft && totalDx > slop)
                            if (validDir && abs(totalDx) > abs(totalDy) * 1.25f) {
                                locked = true
                                dragging = true
                                liveDragOffset = (offset.value - totalDx / widthPx).coerceIn(0f, 1f)
                                change.consume()
                            }
                        } else {
                            change.consume()
                            liveDragOffset = (liveDragOffset - delta.x / widthPx).coerceIn(0f, 1f)
                        }
                    }
                } finally {
                    if (locked && dragging) cancelDrag()
                }
            }
        }

        // 2. Content Initial-pass arbiter:
        //    - Claims generous 44 dp return-edge swipes immediately (preempting WebViews, code blocks, diffs).
        //    - On an active PluginWebView, also claims clean body horizontal swipes whenever the web page
        //      cannot scroll horizontally in that direction, while leaving all vertical scrolling & taps 100% native.
        val initialArbiterModifier = Modifier.pointerInput(
            "dual_content_initial",
            gesturesEnabled,
            widthPx,
            edgePx,
            touchCoordinator,
        ) {
            if (!gesturesEnabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val onStage = latestActiveFace == DualStageFace.STAGE
                if (onStage && touchCoordinator?.isTouchLocked() == true) return@awaitEachGesture
                val inLeftEdge = down.position.x <= edgePx
                val inRightEdge = down.position.x >= (widthPx - edgePx)
                val hasStageScroller = touchCoordinator?.hasActiveStageScroller() == true
                if (!onStage && !inLeftEdge && !inRightEdge) return@awaitEachGesture

                val slop = viewConfiguration.touchSlop
                val tracker = VelocityTracker()
                tracker.addPosition(down.uptimeMillis, down.position)
                var totalDx = 0f
                var totalDy = 0f
                var locked = false
                try {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (locked) {
                                change.consume()
                                finishDrag(liveDragOffset, tracker.calculateVelocity().x)
                            }
                            break
                        }
                        if (!locked && change.isConsumed) break
                        val delta = change.positionChange()
                        tracker.addPosition(change.uptimeMillis, change.position)
                        if (!locked) {
                            totalDx += delta.x
                            totalDy += delta.y
                            if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                            val onLeft = latestActiveFace == latestLeftFace
                            if (onLeft && totalDx > slop) break
                            if (!onLeft && totalDx < -slop) break
                            val validDir = (onLeft && totalDx < -slop) || (!onLeft && totalDx > slop)
                            if (validDir) {
                                val fromReturnEdge = (!onLeft && inLeftEdge) || (onLeft && inRightEdge)
                                val scrollerYields = onStage && hasStageScroller &&
                                    touchCoordinator?.canActiveStageScrollHorizontally(totalDx) != true
                                val edgeTrigger = fromReturnEdge && abs(totalDx) > abs(totalDy) * 1.25f
                                val bodyTrigger = scrollerYields && abs(totalDx) > slop * 1.15f &&
                                    abs(totalDx) > abs(totalDy) * 1.45f
                                if (edgeTrigger || bodyTrigger) {
                                    locked = true
                                    dragging = true
                                    liveDragOffset = (offset.value - totalDx / widthPx).coerceIn(0f, 1f)
                                    change.consume()
                                }
                            }
                        } else {
                            change.consume()
                            liveDragOffset = (liveDragOffset - delta.x / widthPx).coerceIn(0f, 1f)
                        }
                    }
                } finally {
                    if (locked && dragging) cancelDrag()
                }
            }
        }

        // 3. Content Main-pass fallback for regular Compose content (Chat, Markdown, unconsumed Stage areas).
        val contentSwipeModifier = Modifier.pointerInput("dual_content_main", gesturesEnabled, widthPx) {
            if (!gesturesEnabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (latestActiveFace == DualStageFace.STAGE && touchCoordinator?.isTouchLocked() == true) {
                    return@awaitEachGesture
                }
                val slop = viewConfiguration.touchSlop
                val tracker = VelocityTracker()
                tracker.addPosition(down.uptimeMillis, down.position)
                var totalDx = 0f
                var totalDy = 0f
                var locked = false
                try {
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (locked) {
                                change.consume()
                                finishDrag(liveDragOffset, tracker.calculateVelocity().x)
                            }
                            break
                        }
                        val delta = change.positionChange()
                        tracker.addPosition(change.uptimeMillis, change.position)
                        if (!locked) {
                            if (change.isConsumed) break
                            totalDx += delta.x
                            totalDy += delta.y
                            if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                            val onLeft = latestActiveFace == latestLeftFace
                            if (onLeft && totalDx > slop) break
                            if (!onLeft && totalDx < -slop) break
                            val validDir = (onLeft && totalDx < -slop) || (!onLeft && totalDx > slop)
                            if (validDir && abs(totalDx) > abs(totalDy) * 1.25f) {
                                if (latestActiveFace == DualStageFace.STAGE &&
                                    touchCoordinator?.canActiveStageScrollHorizontally(totalDx) == true
                                ) {
                                    break
                                }
                                locked = true
                                dragging = true
                                liveDragOffset = (offset.value - totalDx / widthPx).coerceIn(0f, 1f)
                                change.consume()
                            }
                        } else {
                            change.consume()
                            liveDragOffset = (liveDragOffset - delta.x / widthPx).coerceIn(0f, 1f)
                        }
                    }
                } finally {
                    if (locked && dragging) cancelDrag()
                }
            }
        }

        val p = when {
            sideJustFlipped -> targetOffset
            dragging -> liveDragOffset
            else -> offset.value
        }
        val chatOnLeft = stageSide == StageSide.RIGHT

        Box(Modifier.fillMaxSize().then(initialArbiterModifier).then(contentSwipeModifier)) {
            // Chat page kept alive at all times
            Box(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        translationX = if (chatOnLeft) -p * widthPx else (1f - p) * widthPx
                    },
            ) {
                chatPage()
            }
            // Stage page kept alive at all times
            Box(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        translationX = if (chatOnLeft) (1f - p) * widthPx else -p * widthPx
                    },
            ) {
                stagePage(headerSwipeModifier)
            }
        }
    }
}

@Composable
private fun RotaryPaneHandle(
    value: Float,
    minimum: Float,
    maximum: Float,
    direction: Float,
    rotaryController: RotaryDrawerController,
    resize: (Float) -> Unit,
    save: () -> Unit,
) {
    val colors = LocalBloomColors.current
    val density = LocalDensity.current
    var position by remember { mutableFloatStateOf(value) }
    var draggingResize by remember { mutableStateOf(false) }

    Box(
        Modifier
            .width(HANDLE.dp)
            .fillMaxHeight()
            .semantics {
                progressBarRangeInfo = ProgressBarRangeInfo(value, minimum..maximum)
                setProgress { resize(it.coerceIn(minimum, maximum)); save(); true }
            }
            .pointerInput(rotaryController, value, minimum, maximum, direction) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Main)
                    val slop = viewConfiguration.touchSlop
                    val tracker = VelocityTracker()
                    tracker.addPosition(down.uptimeMillis, down.position)
                    var totalDx = 0f
                    var totalDy = 0f
                    var axis = RightEdgeGestureAxis.UNDECIDED
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) {
                                when (axis) {
                                    RightEdgeGestureAxis.HORIZONTAL_CLOSE -> {
                                        draggingResize = false
                                        save()
                                    }
                                    RightEdgeGestureAxis.VERTICAL_WHEEL -> {
                                        val vyDp = -tracker.calculateVelocity().y / density.density
                                        rotaryController.endWheelDrag(vyDp)
                                    }
                                    RightEdgeGestureAxis.UNDECIDED -> Unit
                                }
                                break
                            }
                            val delta = change.positionChange()
                            tracker.addPosition(change.uptimeMillis, change.position)
                            if (axis == RightEdgeGestureAxis.UNDECIDED) {
                                totalDx += delta.x
                                totalDy += delta.y
                                axis = classifyRightEdgeGesture(totalDx, totalDy, slop, wheelEnabled = true)
                                when (axis) {
                                    RightEdgeGestureAxis.HORIZONTAL_CLOSE -> {
                                        change.consume()
                                        position = value
                                        draggingResize = true
                                        position = (position + direction * totalDx / density.density).coerceIn(minimum, maximum)
                                        resize(position)
                                    }
                                    RightEdgeGestureAxis.VERTICAL_WHEEL -> {
                                        change.consume()
                                        rotaryController.startWheelDrag()
                                        val excessDy = totalDy - sign(totalDy) * slop
                                        if (abs(excessDy) > 0.1f) {
                                            rotaryController.onWheelDragDelta(-excessDy / density.density)
                                        }
                                    }
                                    RightEdgeGestureAxis.UNDECIDED -> Unit
                                }
                            } else if (axis == RightEdgeGestureAxis.HORIZONTAL_CLOSE) {
                                change.consume()
                                position = (position + direction * delta.x / density.density).coerceIn(minimum, maximum)
                                resize(position)
                            } else if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL) {
                                change.consume()
                                if (delta.y != 0f) {
                                    rotaryController.onWheelDragDelta(-delta.y / density.density)
                                }
                            }
                        }
                    } finally {
                        if (draggingResize) {
                            draggingResize = false
                            save()
                        }
                        if (axis == RightEdgeGestureAxis.VERTICAL_WHEEL && rotaryController.wheelActive) {
                            rotaryController.cancelWheelDrag()
                        }
                    }
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.width(1.dp).fillMaxHeight().background(colors.rule))
        Box(
            Modifier
                .size(if (draggingResize || rotaryController.wheelActive) 6.dp else 4.dp, 40.dp)
                .background(if (draggingResize || rotaryController.wheelActive) colors.accent else colors.mute, CircleShape),
        )
    }
}

@Composable
private fun PaneHandle(
    value: Float,
    minimum: Float,
    maximum: Float,
    direction: Float,
    resize: (Float) -> Unit,
    save: () -> Unit,
) {
    val colors = LocalBloomColors.current
    val density = LocalDensity.current.density
    var position by remember { mutableFloatStateOf(value) }
    var dragging by remember { mutableStateOf(false) }
    val state = rememberDraggableState { delta ->
        position = (position + direction * delta / density).coerceIn(minimum, maximum)
        resize(position)
    }
    Box(
        Modifier
            .width(HANDLE.dp)
            .fillMaxHeight()
            .semantics {
                progressBarRangeInfo = ProgressBarRangeInfo(value, minimum..maximum)
                setProgress { resize(it.coerceIn(minimum, maximum)); save(); true }
            }
            .draggable(
                state,
                Orientation.Horizontal,
                onDragStarted = { position = value; dragging = true },
                onDragStopped = { dragging = false; save() },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.width(1.dp).fillMaxHeight().background(colors.rule))
        Box(
            Modifier
                .size(if (dragging) 6.dp else 4.dp, 40.dp)
                .background(if (dragging) colors.accent else colors.mute, CircleShape),
        )
    }
}
