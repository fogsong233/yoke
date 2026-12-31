package fogsong.yoke.ui.screens.surface

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.core.hostActivity
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PhoneApproval
import fogsong.yoke.ui.components.FullscreenCanvas
import fogsong.yoke.ui.components.rememberCanvasZoom

internal class SurfaceInteraction(hasControl: Boolean) {
    private val defaultTool = if (hasControl) SurfaceTool.TOUCH else SurfaceTool.PAN
    var open by mutableStateOf(!hasControl)
        private set
    var tool by mutableStateOf(defaultTool)
        private set

    fun toggle() {
        open = !open
        if (!open && tool != SurfaceTool.PAN) tool = defaultTool
    }

    fun select(next: SurfaceTool) {
        tool = if (next == tool) defaultTool else next
    }
}

internal class RemoteOrientation(private val activity: Activity) {
    private val previous = activity.requestedOrientation
    var landscape by mutableStateOf(false)
        private set

    fun toggle() {
        landscape = !landscape
        activity.requestedOrientation = if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else previous
    }

    fun restore() {
        if (landscape) toggle()
    }
}

@Composable
internal fun LiveViewportPane(
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    modifier: Modifier = Modifier,
    onExit: (() -> Unit)? = null,
) {
    key(surface.hostId, surface.id) {
        val activity = LocalContext.current.hostActivity()
        val orientation = remember(activity) { activity?.let(::RemoteOrientation) }
        DisposableEffect(orientation) { onDispose { orientation?.restore() } }
        var fullscreen by remember { mutableStateOf(false) }
        // A presentation change or rotation cannot switch local panning to remote input.
        val controller = surface.leaseId?.takeIf { surface.leaseHolder == "human" }
        val interaction = remember(controller) { SurfaceInteraction(controller != null) }
        if (onExit != null || fullscreen) {
            val exit = onExit ?: { fullscreen = false }
            FullscreenCanvas(onDismiss = exit) {
                LiveCanvas(surface, state, client, interaction, orientation, Modifier.fillMaxSize(), exit)
            }
        } else {
            LiveCanvas(surface, state, client, interaction, orientation, modifier, null) { fullscreen = true }
        }
    }
}

@Composable
private fun LiveCanvas(
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    interaction: SurfaceInteraction,
    orientation: RemoteOrientation?,
    modifier: Modifier,
    exit: (() -> Unit)?,
    expand: () -> Unit = {},
) {
    val viewer by client.surfacePeer.collectAsState()
    val peer = viewer?.takeIf { it.host == surface.hostId && it.surface == surface.id && state.connected }
    val layout = peer?.video?.layout?.collectAsState()?.value?.takeIf {
        it.matches(surface.width, surface.height, state.surfaceGeometryEpoch)
    }
    val video = peer?.video?.takeIf { layout != null }
    val bitmap = remember(layout != null, state.surfaceFrameBytes) {
        if (layout != null) return@remember null
        state.surfaceFrameBytes?.let { bytes ->
            runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull()
        }
    }
    val epoch = state.surfaceGeometryEpoch
    val projectionReady = surface.projection == null || surface.projection == "active"
    val waitingForControl = surface.approval?.kind == PhoneApproval.Kind.CONTROL
    val notifiedBlocked = surface.approval?.status == PhoneApproval.Status.NOTIFICATIONS_BLOCKED
    val ready = video != null || bitmap != null
    val lease = surface.leaseId?.takeIf { ready && state.ownsSurface(surface, epoch) }
    val input = remember(lease, epoch, client, surface.hostId, surface.id, surface.width, surface.height, surface.geometryEpoch) {
        lease?.let { id ->
            SurfaceInput { packet ->
                if (!client.state.value.ownsSurface(surface, epoch)) return@SurfaceInput false
                val sent = client.sendHumanInput(surface.hostId, surface.id, id, packet, geometryEpoch = epoch)
                if (sent && client.state.value.surfaceFrameTier == "server") {
                    client.requestSurfaceSnapshot(surface.hostId, surface.id)
                }
                sent
            }
        }
    }
    val feedback = when {
        state.surfaceError != null -> state.surfaceError
        waitingForControl -> if (notifiedBlocked) UiText.open_phone_to_approve else UiText.waiting_for_phone_control
        bitmap != null && state.desktopVideoFallback && surface.kind == "desktop" -> UiText.desktop_snapshot_only
        else -> null
    }
    val route = when {
        video != null -> peer.route.wire
        state.surfaceFrameTier == "server" -> UiText.snapshot_mode
        else -> state.surfaceFrameTier
    }
    val content = Size(
        (layout?.width ?: bitmap?.width ?: surface.width).coerceAtLeast(1).toFloat(),
        (layout?.height ?: bitmap?.height ?: surface.height).coerceAtLeast(1).toFloat(),
    )
    val remote = IntSize(
        surface.width.takeIf { it > 0 } ?: content.width.toInt(),
        surface.height.takeIf { it > 0 } ?: content.height.toInt(),
    )
    val zoom = key(epoch) { rememberCanvasZoom(content) }
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    val tool = interaction.tool
    val open = interaction.open
    var cursor by remember(input, remote) { mutableStateOf(Offset(remote.width / 2f, remote.height / 2f)) }
    val pad = open && input != null && tool == SurfaceTool.PAD
    val mapping = SurfaceMapping(zoom.transformedContentBounds, remote)
    LaunchedEffect(feedback) { if (feedback != null && !interaction.open) interaction.toggle() }
    LaunchedEffect(pad, mapping, viewport) {
        if (pad) {
            val position = mapping.toView(cursor)
            if (position.x !in 0f..viewport.width.toFloat() || position.y !in 0f..viewport.height.toFloat()) {
                mapping.toRemote(Offset(viewport.width / 2f, viewport.height / 2f))?.let { cursor = it }
            }
        }
    }
    Box(modifier.background(Color.Black).onSizeChanged { viewport = it }, contentAlignment = Alignment.Center) {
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
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (hint == null) CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp)
                Text(hint ?: UiText.waiting_for_the_first_frame, color = Color.White.copy(alpha = 0.8f),
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
            }
        } else {
            SurfaceFrame(state, surface, remote, zoom, input.takeIf { tool == SurfaceTool.TOUCH },
                content.width / content.height, video, bitmap, interaction::toggle)
            if (pad) RemoteCursor(mapping.toView(cursor))
        }
        if (open) {
            SurfaceHeader(surface, route, exit, expand, orientation) { client.refreshSurface(surface.hostId, surface.id) }
            SurfaceDock(surface, client, state, zoom, viewport, input, tool, select = interaction::select, feedback = feedback.takeIf { ready || waitingForControl }) {
                if (input != null) {
                    RemoteTrackpad(input, zoom, viewport, remote, { cursor }, { cursor = it })
                }
            }
        }
        SurfaceBall(open, viewport, interaction::toggle)
    }
}
