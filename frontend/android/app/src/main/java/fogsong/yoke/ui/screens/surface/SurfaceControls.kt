package fogsong.yoke.ui.screens.surface

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.FitScreen
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Mouse
import androidx.compose.material.icons.rounded.PanTool
import androidx.compose.material.icons.rounded.PersonOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.ScreenRotation
import androidx.compose.material.icons.rounded.TouchApp
import androidx.compose.material.icons.rounded.ZoomOutMap
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.data.model.SurfaceGrant
import fogsong.yoke.data.model.surfaceGrants
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PhoneApproval
import fogsong.yoke.surface.SurfaceQuality
import kotlinx.coroutines.launch
import me.saket.telephoto.zoomable.ZoomableState
import kotlin.math.roundToInt

internal enum class SurfaceTool { PAN, TOUCH, PAD, KEYBOARD, DELEGATE }

private val scrim = Color(0xD0191B20)

@Composable
private fun ToolButton(icon: ImageVector, label: String, active: Boolean = false, enabled: Boolean = true, click: () -> Unit) {
    IconButton(
        onClick = click,
        enabled = enabled,
        modifier = Modifier.size(42.dp).semantics { selected = active },
    ) {
        Icon(
            icon, label, modifier = Modifier
                .background(if (active) Color.White else Color.Transparent, CircleShape)
                .padding(7.dp).size(19.dp),
            tint = if (!enabled) Color.Gray else if (active) Color.Black else Color.White,
        )
    }
}

@Composable
internal fun BoxScope.SurfaceBall(open: Boolean, viewport: IntSize, onClick: () -> Unit) {
    var offset by remember(viewport) { mutableStateOf(Offset.Zero) }
    Box(
        Modifier.align(Alignment.CenterEnd).safeDrawingPadding().padding(12.dp)
            .offset { IntOffset(offset.x.roundToInt(), offset.y.roundToInt()) }
            .size(46.dp).clip(CircleShape).background(scrim)
            .border(1.dp, Color.White.copy(alpha = .23f), CircleShape)
            .pointerInput(viewport) {
                val maxX = (viewport.width - 96.dp.toPx()).coerceAtLeast(0f)
                val maxY = (viewport.height / 2 - 75.dp.toPx()).coerceAtLeast(0f)
                detectDragGestures { change, delta ->
                    change.consume()
                    offset = Offset(
                        (offset.x + delta.x).coerceIn(-maxX, 0f),
                        (offset.y + delta.y).coerceIn(-maxY, maxY),
                    )
                }
            }
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(if (open) Icons.Rounded.Close else Icons.Rounded.MoreHoriz, UiText.remote_tools,
            Modifier.size(21.dp), tint = Color.White)
    }
}

@Composable
internal fun BoxScope.SurfaceDock(
    surface: RemoteSurfaceInfo,
    client: CenterClient,
    state: CenterUiState,
    zoom: ZoomableState,
    viewport: IntSize,
    input: SurfaceInput?,
    tool: SurfaceTool,
    select: (SurfaceTool) -> Unit,
    feedback: String?,
    route: String,
    exit: (() -> Unit)?,
    expand: () -> Unit,
    orientation: RemoteOrientation?,
    quality: SurfaceQuality,
    changeQuality: (SurfaceQuality) -> Unit,
    trackpad: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val ready = surface.available && state.connected && (surface.projection == null || surface.projection == "active")
    val waiting = surface.approval?.kind == PhoneApproval.Kind.CONTROL
    val ai = surface.controlMode == "ai"
    val workspace = if (ready && !waiting && surface.agentControl &&
        (input != null || surface.controlMode == "idle")) client.delegationWorkspace()?.takeIf { it.agents.isNotEmpty() }
        else null
    val canDelegate = workspace != null && workspace.agents.any { agent ->
        state.surfaceGrants(surface.hostId, workspace, agent).any { it.enabled }
    }
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier.align(Alignment.BottomCenter).safeDrawingPadding().imePadding().padding(10.dp)
            .widthIn(max = 520.dp).fillMaxWidth().background(scrim, shape)
            .border(1.dp, Color.White.copy(alpha = .17f), shape).padding(6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (exit != null) ToolButton(Icons.Rounded.Close, UiText.close_label, click = exit)
            else ToolButton(Icons.Rounded.Fullscreen, UiText.fullscreen_preview, click = expand)
            Text(route, Modifier.weight(1f), color = Color.White, fontSize = 12.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            orientation?.let {
                ToolButton(Icons.Rounded.ScreenRotation,
                    if (it.landscape) UiText.remote_restore_orientation else UiText.remote_landscape,
                    active = it.landscape, click = it::toggle)
            }
            if (ready && input == null && !waiting && (surface.leaseHolder != "ai" || surface.agentControl)) {
                CommandKey(UiText.take_control, active = true) {
                    client.grantSurfaceLease(surface.hostId, surface.id, "human")
                }
            }
            if (input != null || ai) {
                CommandKey(UiText.release) { client.revokeSurfaceLease(surface.hostId, surface.id, surface.leaseId) }
            }
        }
        if (feedback != null) Text(feedback, Modifier.padding(horizontal = 8.dp),
            color = Color.LightGray, fontSize = 12.sp)
        KeyRow {
            ToolButton(Icons.Rounded.ZoomOutMap, UiText.reset_zoom) { scope.launch { zoom.resetZoom() } }
            if (surface.viewport) {
                var expanded by remember { mutableStateOf(false) }
                Box {
                    CommandKey(quality.title) { expanded = true }
                    DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
                        SurfaceQuality.entries.forEach { item ->
                            DropdownMenuItem(text = { Text(item.title) }, onClick = {
                                changeQuality(item)
                                expanded = false
                            })
                        }
                    }
                }
            } else ToolButton(Icons.Rounded.FitScreen, UiText.zoom_fill) { scope.launch {
                val bounds = zoom.transformedContentBounds
                if (!bounds.isEmpty && viewport.width > 0 && viewport.height > 0) {
                    zoom.zoomBy(maxOf(viewport.width / bounds.width, viewport.height / bounds.height))
                }
            } }
            if (input != null) {
                ToolButton(Icons.Rounded.PanTool, UiText.remote_pan, tool == SurfaceTool.PAN) { select(SurfaceTool.PAN) }
                ToolButton(Icons.Rounded.TouchApp, UiText.remote_touch, tool == SurfaceTool.TOUCH) { select(SurfaceTool.TOUCH) }
                if (surface.kind == "desktop" || surface.kind == "browser") {
                    ToolButton(Icons.Rounded.Mouse, UiText.remote_trackpad, tool == SurfaceTool.PAD) { select(SurfaceTool.PAD) }
                }
                ToolButton(Icons.Rounded.Keyboard, UiText.remote_keyboard, tool == SurfaceTool.KEYBOARD) {
                    select(SurfaceTool.KEYBOARD)
                }
            }
            if (workspace != null) {
                ToolButton(Icons.Rounded.PersonOutline, UiText.agent, tool == SurfaceTool.DELEGATE && canDelegate, enabled = canDelegate) {
                    select(SurfaceTool.DELEGATE)
                }
            }
            if (!ready) ToolButton(Icons.Rounded.Refresh, UiText.refresh) {
                client.refreshSurface(surface.hostId, surface.id)
            }
        }
        when (tool) {
            SurfaceTool.PAD -> if (input != null) trackpad()
            SurfaceTool.KEYBOARD -> if (input != null) {
                Column(Modifier.verticalScroll(rememberScrollState())) { RemoteKeyboard(surface.kind, input) }
            }
            SurfaceTool.DELEGATE -> if (workspace != null && canDelegate) {
                Text(UiText.remote_delegate, Modifier.padding(horizontal = 8.dp), color = Color.LightGray, fontSize = 12.sp)
                KeyRow {
                    workspace.agents.forEach { agent ->
                        state.surfaceGrants(surface.hostId, workspace, agent).filter { it.enabled }.forEach { option ->
                            val mode = when (option.grant) {
                                SurfaceGrant.READ_ONLY -> UiText.remote_read_only
                                SurfaceGrant.CONTROL -> UiText.remote_control
                            }
                            CommandKey("${agent.name} · $mode") {
                                client.delegateSurface(surface, workspace.id, agent.id, option.grant)
                            }
                        }
                    }
                }
            }
            else -> Unit
        }
    }
}
