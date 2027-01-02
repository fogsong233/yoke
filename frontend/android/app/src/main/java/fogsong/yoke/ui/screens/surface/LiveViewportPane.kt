package fogsong.yoke.ui.screens.surface

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.core.hostActivity
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PhoneApproval
import fogsong.yoke.surface.SurfaceQuality
import fogsong.yoke.surface.surfaceViewport
import fogsong.yoke.ui.components.FullscreenCanvas
import fogsong.yoke.ui.screens.stage.LocalStageTouchCoordinator
import kotlinx.coroutines.delay

internal class RemoteOrientation(private val activity: Activity) {
    private val previous = activity.requestedOrientation.let { current ->
        if (current == ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE) {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        } else {
            current
        }
    }
    var landscape by mutableStateOf(false)
        private set

    fun applyLandscape(enabled: Boolean) {
        if (landscape == enabled) return
        landscape = enabled
        activity.requestedOrientation = if (enabled) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else previous
    }

    fun toggle() = applyLandscape(!landscape)

    fun restore() = applyLandscape(false)
}

@Composable
internal fun LiveViewportPane(
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    modifier: Modifier = Modifier,
    visible: Boolean = true,
    autoTakeover: Boolean = true,
    onToggleAutoTakeover: ((Boolean) -> Unit)? = null,
    onExit: (() -> Unit)? = null,
) {
    // Hoist orientation controller above per-surface key so switching surfaces in landscape
    // never captures SENSOR_LANDSCAPE as the "previous" orientation.
    val activity = LocalContext.current.hostActivity()
    val orientation = remember(activity) { activity?.let(::RemoteOrientation) }
    DisposableEffect(orientation) { onDispose { orientation?.restore() } }

    key(surface.hostId, surface.id) {
        val touchCoordinator = LocalStageTouchCoordinator.current
        var fullscreen by remember { mutableStateOf(false) }
        val activeVisible = visible || fullscreen || onExit != null
        DisposableEffect(touchCoordinator, surface.hostId, surface.id, activeVisible) {
            val lockKey = "viewport:${surface.hostId}/${surface.id}"
            val token = Any()
            if (activeVisible) touchCoordinator?.acquireTouchLock(lockKey, token)
            onDispose { touchCoordinator?.releaseTouchLock(lockKey, token) }
        }

        val viewportState = remember(surface.hostId, surface.id) { RemoteViewportState() }
        var lastGeometryEpoch by remember(surface.hostId, surface.id) { mutableLongStateOf(state.surfaceGeometryEpoch) }
        LaunchedEffect(state.surfaceGeometryEpoch) {
            if (state.surfaceGeometryEpoch != lastGeometryEpoch) {
                lastGeometryEpoch = state.surfaceGeometryEpoch
                viewportState.reset()
            }
        }
        val modifiers = remember(surface.hostId, surface.id) { RemoteModifierState() }
        var manuallyReleased by remember(surface.hostId, surface.id) { mutableStateOf(false) }
        var autoTakeoverAttempted by remember(surface.hostId, surface.id) { mutableStateOf(false) }
        var keyboardOpen by remember(surface.hostId, surface.id) { mutableStateOf(false) }
        var keyboardTab by remember(surface.hostId, surface.id) { mutableStateOf(KeyboardTab.IME) }
        var drawerOpen by remember(surface.hostId, surface.id) { mutableStateOf(false) }
        var virtualMouseEnabled by remember(surface.hostId, surface.id) {
            mutableStateOf(surface.kind == "desktop" || surface.kind == "browser")
        }
        var virtualMouseExpanded by remember(surface.hostId, surface.id) { mutableStateOf(false) }
        var inputMode by remember(surface.hostId, surface.id) { mutableStateOf(RemoteInputMode.DIRECT_TOUCH) }
        var quality by remember(surface.hostId, surface.id) { mutableStateOf(SurfaceQuality.AUTO) }

        val exitFullscreen: () -> Unit = {
            orientation?.restore()
            if (onExit != null) onExit() else fullscreen = false
        }
        val dismissFullscreenOverlayFirst: () -> Unit = {
            when {
                drawerOpen -> drawerOpen = false
                keyboardOpen -> keyboardOpen = false
                else -> exitFullscreen()
            }
        }
        val enterLandscapeFullscreen: () -> Unit = {
            fullscreen = true
            orientation?.applyLandscape(true)
        }

        if (onExit != null || fullscreen) {
            FullscreenCanvas(
                onDismiss = dismissFullscreenOverlayFirst,
                adjustNothingForIme = true,
                excludeEdgeGestures = true,
            ) {
                LiveCanvas(
                    surface = surface,
                    state = state,
                    client = client,
                    viewportState = viewportState,
                    modifiers = modifiers,
                    orientation = orientation,
                    fullscreen = true,
                    visible = activeVisible,
                    quality = quality,
                    onQualityChange = { quality = it },
                    inputMode = inputMode,
                    onInputModeChange = { inputMode = it },
                    keyboardOpen = keyboardOpen,
                    onKeyboardOpenChange = { keyboardOpen = it },
                    keyboardTab = keyboardTab,
                    onKeyboardTabChange = { keyboardTab = it },
                    drawerOpen = drawerOpen,
                    onDrawerOpenChange = { drawerOpen = it },
                    virtualMouseEnabled = virtualMouseEnabled,
                    onToggleVirtualMouse = {
                        virtualMouseEnabled = it
                        if (!it) virtualMouseExpanded = false
                    },
                    virtualMouseExpanded = virtualMouseExpanded,
                    onVirtualMouseExpandedChange = { virtualMouseExpanded = it },
                    autoTakeover = autoTakeover,
                    onToggleAutoTakeover = onToggleAutoTakeover,
                    manuallyReleased = manuallyReleased,
                    onManuallyReleasedChange = { manuallyReleased = it },
                    autoTakeoverAttempted = autoTakeoverAttempted,
                    onAutoTakeoverAttempted = { autoTakeoverAttempted = true },
                    modifier = Modifier.fillMaxSize(),
                    onExitFullscreen = exitFullscreen,
                    onEnterLandscapeFullscreen = enterLandscapeFullscreen,
                )
            }
        } else {
            LiveCanvas(
                surface = surface,
                state = state,
                client = client,
                viewportState = viewportState,
                modifiers = modifiers,
                orientation = orientation,
                fullscreen = false,
                visible = activeVisible,
                quality = quality,
                onQualityChange = { quality = it },
                inputMode = inputMode,
                onInputModeChange = { inputMode = it },
                keyboardOpen = keyboardOpen,
                onKeyboardOpenChange = { keyboardOpen = it },
                keyboardTab = keyboardTab,
                onKeyboardTabChange = { keyboardTab = it },
                drawerOpen = drawerOpen,
                onDrawerOpenChange = { drawerOpen = it },
                virtualMouseEnabled = virtualMouseEnabled,
                onToggleVirtualMouse = {
                    virtualMouseEnabled = it
                    if (!it) virtualMouseExpanded = false
                },
                virtualMouseExpanded = virtualMouseExpanded,
                onVirtualMouseExpandedChange = { virtualMouseExpanded = it },
                autoTakeover = autoTakeover,
                onToggleAutoTakeover = onToggleAutoTakeover,
                manuallyReleased = manuallyReleased,
                onManuallyReleasedChange = { manuallyReleased = it },
                autoTakeoverAttempted = autoTakeoverAttempted,
                onAutoTakeoverAttempted = { autoTakeoverAttempted = true },
                modifier = modifier,
                onExitFullscreen = null,
                onEnterLandscapeFullscreen = enterLandscapeFullscreen,
            )
        }
    }
}

@Composable
private fun LiveCanvas(
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    viewportState: RemoteViewportState,
    modifiers: RemoteModifierState,
    orientation: RemoteOrientation?,
    fullscreen: Boolean,
    visible: Boolean,
    quality: SurfaceQuality,
    onQualityChange: (SurfaceQuality) -> Unit,
    inputMode: RemoteInputMode,
    onInputModeChange: (RemoteInputMode) -> Unit,
    keyboardOpen: Boolean,
    onKeyboardOpenChange: (Boolean) -> Unit,
    keyboardTab: KeyboardTab,
    onKeyboardTabChange: (KeyboardTab) -> Unit,
    drawerOpen: Boolean,
    onDrawerOpenChange: (Boolean) -> Unit,
    virtualMouseEnabled: Boolean,
    onToggleVirtualMouse: (Boolean) -> Unit,
    virtualMouseExpanded: Boolean,
    onVirtualMouseExpandedChange: (Boolean) -> Unit,
    autoTakeover: Boolean,
    onToggleAutoTakeover: ((Boolean) -> Unit)?,
    manuallyReleased: Boolean,
    onManuallyReleasedChange: (Boolean) -> Unit,
    autoTakeoverAttempted: Boolean,
    onAutoTakeoverAttempted: () -> Unit,
    modifier: Modifier,
    onExitFullscreen: (() -> Unit)?,
    onEnterLandscapeFullscreen: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current

    val viewer by client.surfacePeer.collectAsState()
    val peer = viewer?.takeIf { it.host == surface.hostId && it.surface == surface.id && state.connected }
    val layout = peer?.video?.layout?.collectAsState()?.value?.takeIf {
        it.matches(surface.width, surface.height, state.surfaceGeometryEpoch)
    }
    val video = peer?.video?.takeIf { layout != null }
    val region = state.surfaceFrameRegion
    val bitmap = remember(layout != null, state.surfaceFrameBytes, region) {
        if (layout != null && region == null) return@remember null
        state.surfaceFrameBytes?.let { bytes ->
            runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull()
        }
    }

    val epoch = state.surfaceGeometryEpoch
    val projectionReady = surface.projection == null || surface.projection == "active"
    val waitingForControl = surface.approval?.kind == PhoneApproval.Kind.CONTROL
    val notifiedBlocked = surface.approval?.status == PhoneApproval.Status.NOTIFICATIONS_BLOCKED
    val ready = (video != null || bitmap != null) && surface.available && state.connected && projectionReady
    val lease = surface.leaseId?.takeIf { ready && state.ownsSurface(surface, epoch) }
    val coverage by rememberUpdatedState(region.takeIf { video == null })
    val hasLiveVideo by rememberUpdatedState(video != null)
    val input = remember(lease, epoch, client, surface.hostId, surface.id, surface.width, surface.height, surface.geometryEpoch) {
        lease?.let { id ->
            SurfaceInput({ point -> coverage?.contains(point.x, point.y) != false }) { packet ->
                if (!client.state.value.ownsSurface(surface, epoch)) return@SurfaceInput false
                val sent = client.sendHumanInput(surface.hostId, surface.id, id, packet, geometryEpoch = epoch)
                if (sent && !hasLiveVideo) client.requestSurfaceSnapshot(surface.hostId, surface.id, interactive = true)
                sent
            }
        }
    }

    // Auto-takeover immediately upon entry when idle (no waiting for slow first frame!)
    // if enabled in Settings and visible. Retries once if the initial grant raced with watch startup.
    val canRequestAutoTakeover = surface.available && state.connected && projectionReady
    LaunchedEffect(
        autoTakeover,
        visible,
        canRequestAutoTakeover,
        surface.controlMode,
        surface.leaseHolder,
        waitingForControl,
        manuallyReleased,
        autoTakeoverAttempted,
    ) {
        if (RemoteAutoTakeoverPolicy.shouldAutoTakeover(
                enabled = autoTakeover,
                ready = canRequestAutoTakeover,
                controlMode = surface.controlMode,
                leaseHolder = surface.leaseHolder,
                waitingForApproval = waitingForControl,
                manuallyReleased = manuallyReleased,
                alreadyAttempted = autoTakeoverAttempted,
                visible = visible,
            )
        ) {
            val sent = client.grantSurfaceLease(surface.hostId, surface.id, "human")
            if (sent) {
                onAutoTakeoverAttempted()
                delay(1500)
                val latest = client.state.value.surfaces.firstOrNull {
                    it.hostId == surface.hostId && it.id == surface.id
                }
                if (latest != null && latest.available && latest.controlMode == "idle" &&
                    latest.leaseHolder == null && !manuallyReleased && visible && autoTakeover
                ) {
                    client.grantSurfaceLease(surface.hostId, surface.id, "human")
                }
            }
        }
    }

    // Keep an active human lease renewed while the user is actively viewing/controlling so the 120s
    // lease TTL never silently drops control mid-session.
    LaunchedEffect(visible, input != null, manuallyReleased, surface.hostId, surface.id) {
        if (!visible || input == null || manuallyReleased) return@LaunchedEffect
        while (true) {
            delay(60_000)
            if (client.state.value.connected && !manuallyReleased) {
                client.grantSurfaceLease(surface.hostId, surface.id, "human")
            }
        }
    }

    // Reset held modifiers whenever human control is lost.
    LaunchedEffect(input == null) {
        if (input == null) modifiers.reset()
    }

    val feedback = when {
        state.surfaceError != null -> state.surfaceError
        waitingForControl -> if (notifiedBlocked) UiText.open_phone_to_approve else UiText.waiting_for_phone_control
        bitmap != null && state.desktopVideoFallback && surface.kind == "desktop" -> UiText.desktop_snapshot_only
        else -> null
    }
    val stats = peer?.stats?.collectAsState()?.value
    val route = when {
        peer?.lan == true -> UiText.remote_lan
        video != null -> if (peer.route.wire == "relay") UiText.remote_turn else UiText.remote_direct
        state.surfaceFrameTier == "server" -> UiText.snapshot_mode
        else -> state.surfaceFrameTier
    }.let { if (stats == null) it else "$it · ${UiText.remoteNetworkStats(stats.rttMs, stats.fps)}" }

    val contentW = (surface.width.takeIf { it > 0 } ?: layout?.width ?: bitmap?.width ?: 1)
    val contentH = (surface.height.takeIf { it > 0 } ?: layout?.height ?: bitmap?.height ?: 1)
    val remote = IntSize(contentW, contentH)

    var viewport by remember { mutableStateOf(IntSize.Zero) }
    var keyboardOverlayHeightPx by remember { mutableIntStateOf(0) }
    // Keep single stable MutableState instances across remote resolution updates so pointerInput
    // lambdas never mutate an abandoned state object.
    var focusRemote by remember { mutableStateOf(Offset(remote.width / 2f, remote.height / 2f)) }
    var pointerRemote by remember { mutableStateOf(Offset(remote.width / 2f, remote.height / 2f)) }
    LaunchedEffect(remote) {
        val center = Offset(remote.width / 2f, remote.height / 2f)
        focusRemote = center
        pointerRemote = center
    }
    var rippleSeq by remember { mutableLongStateOf(0L) }
    var activeRipple by remember { mutableStateOf<TouchRipple?>(null) }

    BackHandler(enabled = drawerOpen) { onDrawerOpenChange(false) }
    BackHandler(enabled = !drawerOpen && keyboardOpen) {
        onKeyboardOpenChange(false)
        keyboardOverlayHeightPx = 0
    }

    LaunchedEffect(input == null) {
        if (input == null) {
            onKeyboardOpenChange(false)
            keyboardOverlayHeightPx = 0
            onVirtualMouseExpandedChange(false)
        }
    }

    val isLandscapeLayout = viewport.width > viewport.height && viewport.width > 0
    val showLandscapeRightRail = isLandscapeLayout && fullscreen && !keyboardOpen
    val showLeftModifierRail = input != null && !keyboardOpen
    val leftRailPx = if (isLandscapeLayout && showLeftModifierRail) with(density) { LANDSCAPE_LEFT_RAIL_WIDTH.toPx() } else 0f
    val rightRailPx = if (showLandscapeRightRail) with(density) { LANDSCAPE_RIGHT_RAIL_WIDTH.toPx() } else 0f

    val rawImeBottomPx = WindowInsets.ime.getBottom(density).toFloat()
    val navBottomPx = if (fullscreen) 0f else WindowInsets.navigationBars.getBottom(density).toFloat()
    val imeSystemBottomPx = (rawImeBottomPx - navBottomPx).coerceAtLeast(0f)
    val effectiveBottomInsetPx = if (keyboardOpen) {
        imeSystemBottomPx + keyboardOverlayHeightPx.toFloat()
    } else {
        0f
    }

    val baseInsets = ViewportInsets(leftPx = leftRailPx, rightPx = rightRailPx)
    val baseRect = fitContentRect(viewport, remote, baseInsets)
    val contentBounds = viewportState.bounds(
        viewport = viewport,
        remote = remote,
        baseInsets = baseInsets,
        imeInsetPx = effectiveBottomInsetPx,
        rightRailPxWhenZoomed = rightRailPx,
    )

    // Automatically shift the remote viewport upward when IME/keyboard opens (especially in landscape)
    // so the tapped/cursor region stays cleanly visible in the top strip; reclamp smoothly on close.
    LaunchedEffect(effectiveBottomInsetPx, keyboardOpen) {
        if (keyboardOpen && effectiveBottomInsetPx > 0f) {
            viewportState.ensureAnchorVisibleAboveIme(
                viewport = viewport,
                remote = remote,
                baseInsets = baseInsets,
                imeInsetPx = effectiveBottomInsetPx,
                rightRailPxWhenZoomed = rightRailPx,
                anchorRemote = focusRemote,
                marginPx = with(density) { 20.dp.toPx() },
            )
        } else if (!keyboardOpen) {
            viewportState.reclamp(viewport, remote, baseInsets, 0f, rightRailPx)
        }
    }

    // ROI viewport reporting for sharp 4K zoomed regions
    val subscription = if (surface.viewport) {
        surfaceViewport(contentBounds, viewport, quality, reportFit = peer?.lan == true)
    } else null
    LaunchedEffect(subscription, surface.hostId, surface.id, epoch) {
        delay(120)
        client.updateSurfaceViewport(surface.hostId, surface.id, subscription)
    }

    val canTakeControl = ready && input == null && !waitingForControl &&
        (surface.leaseHolder != "ai" || surface.agentControl)
    val toggleControl: () -> Unit = {
        if (input != null || surface.controlMode == "ai") {
            onManuallyReleasedChange(true)
            client.revokeSurfaceLease(surface.hostId, surface.id, surface.leaseId)
        } else if (canTakeControl) {
            onManuallyReleasedChange(false)
            client.grantSurfaceLease(surface.hostId, surface.id, "human")
        }
    }

    val latestViewport by rememberUpdatedState(viewport)
    val latestRemote by rememberUpdatedState(remote)
    val latestBaseInsets by rememberUpdatedState(baseInsets)
    val latestImeInset by rememberUpdatedState(effectiveBottomInsetPx)
    val latestRightRailZoom by rememberUpdatedState(rightRailPx)
    val latestInput by rememberUpdatedState(input)
    val latestInputMode by rememberUpdatedState(inputMode)
    val latestPointerRemote by rememberUpdatedState(pointerRemote)
    val latestFeedback by rememberUpdatedState(feedback)
    val supportsDesktopModifiers = surface.kind != "android"
    val latestSupportsDesktopModifiers by rememberUpdatedState(supportsDesktopModifiers)
    val latestSupportsLiveDrag by rememberUpdatedState(surface.liveDrag)

    Box(
        modifier = modifier
            .background(Color.Black)
            .onSizeChanged { viewport = it },
    ) {
        if (!ready) {
            val hint = when {
                !surface.available -> UiText.screen_unavailable
                !projectionReady && notifiedBlocked -> UiText.open_phone_to_approve
                surface.projection == "requesting" -> UiText.waiting_for_phone_projection
                surface.projection == "idle" -> UiText.phone_projection_idle
                state.surfaceError != null -> state.surfaceError
                state.desktopVideoFallback && surface.kind == "desktop" -> UiText.desktop_connection_unavailable
                else -> null
            }
            Column(
                modifier = Modifier.align(Alignment.Center),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (hint == null) CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp)
                Text(
                    hint ?: UiText.waiting_for_the_first_frame,
                    color = Color.White.copy(alpha = 0.8f),
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }
        } else {
            SurfaceFrame(
                state = state,
                surface = surface,
                remote = remote,
                baseRect = baseRect,
                contentBounds = contentBounds,
                video = video,
                bitmap = bitmap,
                region = region,
                modifier = Modifier.remoteSurfaceGestures(
                    viewportState = viewportState,
                    modifiers = modifiers,
                    scope = scope,
                    haptic = haptic,
                    viewportProvider = { latestViewport },
                    remoteProvider = { latestRemote },
                    baseInsetsProvider = { latestBaseInsets },
                    imeInsetProvider = { latestImeInset },
                    rightRailZoomProvider = { latestRightRailZoom },
                    inputProvider = { latestInput },
                    inputModeProvider = { latestInputMode },
                    allowRightClickProvider = { latestSupportsDesktopModifiers },
                    supportsLiveDragProvider = { latestSupportsLiveDrag },
                    pointerRemoteProvider = { latestPointerRemote },
                    onPointerRemoteChange = { pointerRemote = it },
                    onFocusRemote = { focusRemote = it },
                    onRipple = { pos, right ->
                        activeRipple = TouchRipple(++rippleSeq, pos, right)
                    },
                    onViewOnlyTap = {
                        if (latestFeedback != null) onDrawerOpenChange(true)
                    },
                ),
            )
            if (input != null && inputMode == RemoteInputMode.POINTER && !virtualMouseExpanded) {
                RemoteCursor(SurfaceMapping(contentBounds, remote).toView(pointerRemote))
            }
            TouchRippleOverlay(activeRipple)
        }

        // Left-side 3 quick modifier / mode boxes (Scroll / Right-click / Ctrl)
        if (showLeftModifierRail) {
            RemoteModifierRail(
                modifiers = modifiers,
                landscape = isLandscapeLayout,
                translucentOverlay = viewportState.scale > 1.02f || !isLandscapeLayout,
                supportsDesktopModifiers = supportsDesktopModifiers,
                modifier = Modifier.align(Alignment.CenterStart),
            )
        }

        // Right-side Precision Mini-Mouse (`虚拟鼠标`) for desktop/browser surfaces
        if (input != null && virtualMouseEnabled && !keyboardOpen && ready) {
            RemoteVirtualMouse(
                expanded = virtualMouseExpanded,
                onExpandedChange = onVirtualMouseExpandedChange,
                viewport = viewport,
                contentBounds = contentBounds,
                remote = remote,
                input = input,
                modifiers = modifiers,
                rightMarginPx = rightRailPx,
                imeInsetPx = effectiveBottomInsetPx,
                supportsLiveDrag = surface.liveDrag,
                onCursorFocus = { focusRemote = it },
                onRipple = { pos, right -> activeRipple = TouchRipple(++rippleSeq, pos, right) },
            )
        }

        // Landscape Right Dock Rail OR Portrait Minimal Floating Top-Right Bar
        if (showLandscapeRightRail) {
            RemoteRightRail(
                surface = surface,
                hasControl = input != null,
                keyboardOpen = keyboardOpen,
                drawerOpen = drawerOpen,
                onToggleDrawer = { onDrawerOpenChange(!drawerOpen) },
                onToggleKeyboard = {
                    onDrawerOpenChange(false)
                    onKeyboardOpenChange(!keyboardOpen)
                },
                onShowDesktop = { input?.nav(SurfaceNav.HOME) },
                onShowAllWindows = { input?.nav(SurfaceNav.RECENTS) },
                onNavBack = { input?.nav(SurfaceNav.BACK) },
                onExitFullscreen = onExitFullscreen,
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        } else if (!keyboardOpen) {
            RemoteCompactBar(
                surface = surface,
                hasControl = input != null,
                canTakeControl = canTakeControl,
                fullscreen = fullscreen,
                keyboardOpen = keyboardOpen,
                drawerOpen = drawerOpen,
                onToggleControl = toggleControl,
                onEnterLandscapeFullscreen = onEnterLandscapeFullscreen,
                onExitFullscreen = onExitFullscreen,
                onToggleKeyboard = {
                    onDrawerOpenChange(false)
                    onKeyboardOpenChange(!keyboardOpen)
                },
                onToggleDrawer = { onDrawerOpenChange(!drawerOpen) },
            )
        }

        // Slide-over `操作` Actions Drawer
        if (drawerOpen) {
            RemoteActionsDrawer(
                surface = surface,
                client = client,
                state = state,
                hasControl = input != null,
                canTakeControl = canTakeControl,
                route = route,
                feedback = feedback.takeIf { ready || waitingForControl },
                fullscreen = fullscreen,
                orientation = orientation,
                onRotate = {
                    if (!fullscreen && orientation?.landscape == false) onEnterLandscapeFullscreen()
                    else orientation?.toggle()
                },
                quality = quality,
                onQualityChange = onQualityChange,
                inputMode = inputMode,
                onInputModeChange = onInputModeChange,
                virtualMouseEnabled = virtualMouseEnabled,
                onToggleVirtualMouse = onToggleVirtualMouse,
                autoTakeover = autoTakeover,
                onToggleAutoTakeover = onToggleAutoTakeover,
                rightMarginPx = rightRailPx,
                onResetZoom = viewportState::reset,
                onToggleControl = toggleControl,
                onToggleFullscreen = {
                    if (fullscreen && onExitFullscreen != null) onExitFullscreen()
                    else onEnterLandscapeFullscreen()
                },
                onShowDesktop = { input?.nav(SurfaceNav.HOME) },
                onShowAllWindows = { input?.nav(SurfaceNav.RECENTS) },
                onRefresh = { client.refreshSurface(surface.hostId, surface.id) },
                onDismiss = { onDrawerOpenChange(false) },
            )
        }

        // 3-tab Keyboard / IME Overlay docked cleanly right above the system IME
        if (keyboardOpen && input != null) {
            val imeBottomDp = with(density) { imeSystemBottomPx.toDp() }
            RemoteKeyboardOverlay(
                target = surface.kind,
                input = input,
                tab = keyboardTab,
                onSelectTab = onKeyboardTabChange,
                onDismiss = {
                    onKeyboardOpenChange(false)
                    keyboardOverlayHeightPx = 0
                },
                onOverlayHeightChanged = { keyboardOverlayHeightPx = it },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = imeBottomDp),
            )
        }
    }
}
