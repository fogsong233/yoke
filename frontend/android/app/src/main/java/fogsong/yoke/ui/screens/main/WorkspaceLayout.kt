package fogsong.yoke.ui.screens.main

import android.content.Context
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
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
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlinx.coroutines.launch

private const val HANDLE = 16f
private const val MIN_CHAT = 344f
private const val MIN_LEFT = 248f
private const val MIN_RIGHT = 292f
private const val TWO = MIN_CHAT + MIN_RIGHT + HANDLE
private const val THREE = TWO + MIN_LEFT + HANDLE

internal data class PaneWidths(val left: Float, val right: Float, val maxLeft: Float, val maxRight: Float)

internal fun paneWidths(width: Float, leftRatio: Float, rightRatio: Float, pinned: Boolean): PaneWidths {
    // Reserve room for the inspector before it opens so the drawer stays still.
    val maxLeft = minOf(460f, width - MIN_CHAT - HANDLE -
        if (width >= THREE) MIN_RIGHT + HANDLE else 0f).coerceAtLeast(MIN_LEFT)
    val left = (leftRatio * width).coerceIn(MIN_LEFT, maxLeft)
    val maxRight = (width - MIN_CHAT - HANDLE -
        if (width >= THREE && pinned) left + HANDLE else 0f).coerceAtLeast(MIN_RIGHT)
    return PaneWidths(left, (rightRatio * width).coerceIn(MIN_RIGHT, maxRight), maxLeft, maxRight)
}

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
    BoxWithConstraints(Modifier.fillMaxSize().background(LocalBloomColors.current.bg)
        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))) {
        val width = maxWidth.value
        if (width < TWO) {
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
            AnimatedVisibility(showLeft,
                enter = expandHorizontally(tween(320, easing = BloomEase), Alignment.End),
                exit = shrinkHorizontally(tween(280, easing = BloomEase), Alignment.End)) {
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
                content(if (surfaces) route else MainRoute.Chat, {
                    if (panel != null && width < THREE) {
                        pinned = true
                        closePanel()
                    } else pinned = !pinned
                }, true)
            }
            AnimatedVisibility(panel != null,
                enter = expandHorizontally(tween(340, easing = BloomEase), Alignment.Start),
                exit = shrinkHorizontally(tween(280, easing = BloomEase), Alignment.Start)) {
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

@Composable
private fun PaneHandle(value: Float, minimum: Float, maximum: Float, direction: Float,
                       resize: (Float) -> Unit, save: () -> Unit) {
    val colors = LocalBloomColors.current
    val density = LocalDensity.current.density
    var position by remember { mutableFloatStateOf(value) }
    var dragging by remember { mutableStateOf(false) }
    val state = rememberDraggableState { delta ->
        position = (position + direction * delta / density).coerceIn(minimum, maximum)
        resize(position)
    }
    Box(Modifier.width(HANDLE.dp).fillMaxHeight()
        .semantics {
            progressBarRangeInfo = ProgressBarRangeInfo(value, minimum..maximum)
            setProgress { resize(it.coerceIn(minimum, maximum)); save(); true }
        }
        .draggable(state, Orientation.Horizontal,
            onDragStarted = { position = value; dragging = true },
            onDragStopped = { dragging = false; save() }),
        contentAlignment = Alignment.Center) {
        Box(Modifier.width(1.dp).fillMaxHeight().background(colors.rule))
        Box(Modifier.size(if (dragging) 6.dp else 4.dp, 40.dp)
            .background(if (dragging) colors.accent else colors.mute, CircleShape))
    }
}
