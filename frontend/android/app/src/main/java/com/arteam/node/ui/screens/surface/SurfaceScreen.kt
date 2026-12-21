package com.arteam.node.ui.screens.surface

import com.arteam.node.UiText
import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.PanTool
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.arteam.node.logic.CenterClient
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.arteam.node.PeerRoute
import com.arteam.node.SurfacePeerViewer
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.RemoteSurfaceInfo
import androidx.compose.ui.draw.rotate
import com.arteam.node.ui.components.BloomArtIcon
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsIconBadge
import com.arteam.node.ui.theme.StatusPill
import com.arteam.node.ui.theme.bloomSplicedShape
import org.json.JSONObject

internal data class DeviceRoot(val id: String, val name: String, val path: String, val project: Boolean, val device: Boolean = false)

internal fun CenterUiState.deviceRoots(host: String): List<DeviceRoot> {
    if (!connected || hostById(host)?.connected != true) return emptyList()
    val roots = buildList {
        projects.filter { it.hostId == host && !it.taskProject && it.root.isNotBlank() && !it.isArchived }
            .forEach { add(DeviceRoot(it.id, it.name, it.root, true)) }
        workspaces.filter { it.hostId == host && !it.task && !it.isArchived }
            .forEach { add(DeviceRoot(it.id, it.name, it.cwd, false)) }
    }
    val workspace = roots.firstOrNull { !it.project }
    val shortcuts = if (workspace == null) emptyList() else buildList {
        add(DeviceRoot(workspace.id, UiText.device_home, "~", false, true))
        val drives = roots.map { it.path.replace('\\', '/') }.filter { it.matches(Regex("[A-Za-z]:/.*")) }
            .map { it.take(2).uppercase() + "/" }.distinct().sorted()
        for (path in drives.ifEmpty { listOf("/") }) add(DeviceRoot(workspace.id, path, path, false, true))
    }
    return shortcuts + roots.distinctBy { it.path.ifBlank { it.id } }.sortedBy { it.name.lowercase() }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SurfaceScreen(
    activeWorkspaceId: String?,
    state: CenterUiState,
    client: CenterClient,
    imageLoader: com.arteam.node.data.media.ImageLoader,
    onDownload: (String, String?, String, Long) -> Unit,
    onBack: () -> Unit,
) {
    val viewModel = remember(client) { SurfaceViewModel(client) }
    val activeSurface = remember(state.surfaces, state.activeSurfaceHostId, state.activeSurfaceId) {
        state.surfaces.firstOrNull {
            it.hostId == state.activeSurfaceHostId && it.id == state.activeSurfaceId
        }
    }

    val latestHostId by rememberUpdatedState(state.activeSurfaceHostId)
    val latestSurfaceId by rememberUpdatedState(state.activeSurfaceId)

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    LaunchedEffect(state.connected) {
        if (state.connected) viewModel.listSurfaces()
    }
    LaunchedEffect(state.connected, activeSurface?.hostId, activeSurface?.id, activeSurface?.available,
        activeSurface?.projection, lifecycle) {
        val target = activeSurface ?: return@LaunchedEffect
        if (!state.connected || !target.available ||
            (target.projection != null && target.projection != "active")) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val host = target.hostId
            val id = target.id
            client.bindSurface(host, id, "server")
            // Keep showing snapshots during ICE negotiation and after a failed route.
            launch {
                while (isActive) {
                    client.requestSurfaceSnapshot(host, id)
                    delay(1500)
                }
            }
            for (route in PeerRoute.entries) {
                try {
                    SurfacePeerViewer(client, host, id).stream(context, route)
                } catch (failure: Exception) {
                    currentCoroutineContext().ensureActive()
                    android.util.Log.w("SurfaceViewer", "Route " + route.wire + " failed: " + failure.javaClass.simpleName)
                } catch (failure: LinkageError) {
                    android.util.Log.w("SurfaceViewer", "WebRTC unavailable", failure)
                    client.bindSurface(host, id, "server")
                    break
                }
                client.bindSurface(host, id, "server")
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            val hostId = latestHostId
            val surfId = latestSurfaceId
            if (hostId != null && surfId != null) {
                viewModel.unwatch(hostId, surfId)
            }
        }
    }

    var deviceId by remember { mutableStateOf<String?>(null) }
    var selectedRoot by remember { mutableStateOf<DeviceRoot?>(null) }
    val host = state.hostById(deviceId)
    val roots = deviceId?.let { state.deviceRoots(it) }.orEmpty()
    if (deviceId != null) {
        androidx.activity.compose.BackHandler { selectedRoot = null; deviceId = null }
        val root = selectedRoot
        if (root != null && root in roots) {
            com.arteam.node.ui.screens.files.FilesScreen(
                root.id, root.name, root.project, null, root.path.takeIf { root.device }, 0, client, imageLoader,
                deviceBrowser = root.device,
                onDownload = { url, name, size -> onDownload(url, name, root.name, size) },
                onBack = { selectedRoot = null },
            )
            return
        }
    }
    val bloom = LocalBloomColors.current
    Column(modifier = Modifier.fillMaxSize().background(bloom.bg).navigationBarsPadding().imePadding()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(
                onClick = {
                    if (deviceId != null) {
                        selectedRoot = null
                        deviceId = null
                    } else if (activeSurface != null) {
                        viewModel.unwatch(activeSurface.hostId, activeSurface.id)
                    } else {
                        onBack()
                    }
                },
                shape = CircleShape,
                color = bloom.pane,
                modifier = Modifier.size(44.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    BloomArtIcon("expand_more", size = 20.dp, tint = bloom.ink, modifier = Modifier.rotate(90f))
                }
            }
            Text(
                text = if (deviceId != null) host?.label ?: UiText.device_files else activeSurface?.title ?: UiText.devices_and_screens,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Surface(
                onClick = {
                    if (activeSurface != null) {
                        if (activeSurface.projection == "idle") viewModel.watch(activeSurface.hostId, activeSurface.id)
                        else viewModel.snapshot(activeSurface.hostId, activeSurface.id)
                    } else {
                        viewModel.listSurfaces()
                    }
                },
                shape = CircleShape,
                color = bloom.pane,
                modifier = Modifier.size(40.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    BloomArtIcon("refresh", size = 19.dp, tint = bloom.ink)
                }
            }
        }

        if (deviceId != null) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp)) {
                item {
                    val hint = when {
                        host?.connected != true || !state.connected -> UiText.device_is_offline
                        roots.isEmpty() -> UiText.this_device_has_no_projects_or_folder
                        roots.none { it.device } -> UiText.a_folder_workspace_on_this_device_is
                        else -> UiText.open_a_device_folder_to_enter_an
                    }
                    Text(hint, color = bloom.dim, modifier = Modifier.padding(horizontal = 6.dp, vertical = 10.dp))
                }
                itemsIndexed(roots, key = { _, root -> root.project.toString() + root.id + ":" + root.device + ":" + root.path }) { idx, root ->
                    Row(Modifier.fillMaxWidth().clip(bloomSplicedShape(idx, roots.size, outer = 22.dp, inner = 5.dp))
                        .background(bloom.pane).clickable { selectedRoot = root }.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        BloomArtIcon("folder_open", size = 22.dp, tint = bloom.accent)
                        Column(Modifier.weight(1f)) {
                            Text(root.name, color = bloom.ink, fontWeight = FontWeight.Medium)
                            if (root.path.isNotBlank()) Text(root.path, style = MaterialTheme.typography.bodySmall,
                                color = bloom.dim, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        } else if (activeSurface != null) {
            LiveViewportPane(
                activeWorkspaceId = activeWorkspaceId,
                surface = activeSurface,
                state = state,
                client = client,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            SurfaceDeviceList(
                state = state,
                activeWorkspaceId = activeWorkspaceId,
                client = client,
                onBrowse = { deviceId = it },
                onSelect = { s -> viewModel.watch(s.hostId, s.id, tier = "server") },
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
private fun SurfaceDeviceList(
    state: CenterUiState,
    activeWorkspaceId: String?,
    client: CenterClient,
    onBrowse: (String) -> Unit,
    onSelect: (RemoteSurfaceInfo) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val workspace = state.workspaceById(activeWorkspaceId)?.takeIf { !it.isArchived && it.agents.isNotEmpty() }
    val phone = state.surfaces.firstOrNull { it.kind == "android" && it.hostId == workspace?.hostId && it.available }
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (workspace != null && phone != null && state.connected) {
            item(key = "ai-control") {
                AiControlCard(workspace.id, workspace.name, phone, state.surfaceError, client)
                Spacer(Modifier.height(12.dp))
            }
        }
        item {
            Text(
                text = UiText.online_devices,
                style = MaterialTheme.typography.titleSmall,
                color = bloom.accent,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(start = 6.dp, bottom = 6.dp),
            )
        }
        itemsIndexed(state.hosts, key = { _, it -> "h_${it.id}" }) { idx, host ->
            Surface(
                shape = bloomSplicedShape(idx, state.hosts.size, outer = 22.dp, inner = 5.dp),
                color = bloom.pane,
                modifier = Modifier.fillMaxWidth().clickable(enabled = state.connected && host.connected) { onBrowse(host.id) },
            ) {
                Row(
                    modifier = Modifier.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    SettingsIconBadge(
                        if (host.codexOnly) Icons.Rounded.PhoneAndroid else Icons.Rounded.Computer,
                        containerColor = if (state.connected && host.connected) bloom.sel else bloom.soft,
                        contentColor = if (state.connected && host.connected) bloom.selink else bloom.dim,
                    )
                    Column(Modifier.weight(1f)) {
                        Text(host.label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = bloom.ink)
                        val meta = buildList {
                            add(host.id)
                            host.metrics?.let { m ->
                                add("CPU ${m.cpuUsage.toInt()}%")
                                val usedGb = m.memUsed / (1024.0 * 1024.0 * 1024.0)
                                val totGb = m.memTotal / (1024.0 * 1024.0 * 1024.0)
                                add(String.format("%.1f/%.1fG", usedGb, totGb))
                            }
                        }.joinToString(" · ")
                        Text(meta, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                    }
                    if (host.connected && state.connected) BloomArtIcon("folder_open", size = 21.dp, tint = bloom.strong)
                    StatusPill(
                        if (host.connected && state.connected) UiText.online_label else UiText.offline,
                        if (state.connected && host.connected) semantic.successContainer else bloom.soft,
                        if (state.connected && host.connected) bloom.ok else bloom.dim,
                    )
                }
            }
        }

        item {
            Spacer(Modifier.height(14.dp))
            Text(
                text = UiText.available_screens(state.surfaces.size),
                style = MaterialTheme.typography.titleSmall,
                color = bloom.accent,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(start = 6.dp, bottom = 6.dp),
            )
        }

        if (state.surfaces.isEmpty()) {
            item {
                Text(
                    text = UiText.no_remote_screens_or_browser_views_check,
                    style = MaterialTheme.typography.bodyMedium,
                    color = bloom.dim,
                    modifier = Modifier.padding(horizontal = 6.dp),
                )
            }
        } else {
            itemsIndexed(state.surfaces, key = { _, it -> "${it.hostId}/${it.id}" }) { idx, surf ->
                Surface(
                    shape = bloomSplicedShape(idx, state.surfaces.size, outer = 22.dp, inner = 5.dp),
                    color = bloom.pane,
                    modifier = Modifier.fillMaxWidth().clickable { onSelect(surf) },
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SettingsIconBadge(Icons.Rounded.Visibility)
                        Column(Modifier.weight(1f)) {
                            Text(surf.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            Text(
                                "${surf.hostId} · ${surf.kind} · ${surf.width}×${surf.height}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        StatusPill(
                            surf.controlMode,
                            MaterialTheme.colorScheme.secondaryContainer,
                            MaterialTheme.colorScheme.onSecondaryContainer,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AiControlCard(
    workspaceId: String, name: String, phone: RemoteSurfaceInfo, error: String?, client: CenterClient,
) {
    val bloom = LocalBloomColors.current
    val owned = !phone.leaseId.isNullOrBlank()
    val granted = owned && phone.leaseHolder == "ai" && phone.leaseWorkspaceId == workspaceId
    val busy = owned || phone.controlMode != "idle"
    var waiting by remember(workspaceId, phone.hostId, phone.id, busy) { mutableStateOf(false) }
    var timedOut by remember(workspaceId, phone.hostId, phone.id, busy) { mutableStateOf(false) }
    LaunchedEffect(waiting, error) {
        if (waiting) {
            if (error == null) {
                delay(30_000)
                timedOut = true
                client.listSurfaces()
            }
            waiting = false
        }
    }
    Column(Modifier.fillMaxWidth().clip(BloomShape(22.dp)).background(bloom.pane).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(UiText.aiScreen(phone.title), color = bloom.ink, fontWeight = FontWeight.SemiBold)
        Text(when {
            granted -> UiText.aiScreenActive(name)
            busy -> UiText.aiScreenBusy
            waiting -> UiText.aiScreenPending
            timedOut -> UiText.aiScreenExpired
            else -> UiText.aiScreenHint
        }, color = bloom.dim, style = MaterialTheme.typography.bodyMedium)
        if (owned || !busy && !waiting) {
            Surface(
                onClick = {
                    if (owned) client.revokeSurfaceLease(phone.hostId, phone.id, phone.leaseId)
                    else {
                        timedOut = false
                        waiting = client.grantSurfaceLease(phone.hostId, phone.id, "ai", workspaceId = workspaceId)
                    }
                },
                shape = BloomShape(20.dp), color = bloom.accent, contentColor = bloom.on,
            ) {
                Text(if (owned) UiText.release else UiText.aiControlFor(name),
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp), fontWeight = FontWeight.Medium)
            }
        }
    }
}

@Composable
private fun LiveViewportPane(
    activeWorkspaceId: String?,
    surface: RemoteSurfaceInfo,
    state: CenterUiState,
    client: CenterClient,
    modifier: Modifier = Modifier,
) {
    val semantic = LocalSemanticColors.current
    val bitmap = remember(state.surfaceFrameBytes) {
        state.surfaceFrameBytes?.let { bytes ->
            runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull()
        }
    }
    var canvasSize by remember { mutableStateOf(IntSize.Zero) }
    var textInput by remember { mutableStateOf("") }
    val holdingHuman = surface.leaseHolder == "human" && !surface.leaseId.isNullOrBlank()
    val aspect = remember(state.surfaceFrameWidth, state.surfaceFrameHeight, surface.width, surface.height) {
        val w = if (state.surfaceFrameWidth > 0) state.surfaceFrameWidth else surface.width
        val h = if (state.surfaceFrameHeight > 0) state.surfaceFrameHeight else surface.height
        if (w > 0 && h > 0) (w.toFloat() / h).coerceIn(0.4f, 2.5f) else 16f / 9f
    }

    Column(
        modifier = modifier.padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        state.workspaceById(activeWorkspaceId)?.takeIf {
            it.hostId == surface.hostId && !it.isArchived && it.agents.isNotEmpty()
        }?.let { workspace ->
            if (surface.leaseId.isNullOrBlank()) {
                FilledTonalButton(onClick = {
                    client.grantSurfaceLease(surface.hostId, surface.id, "ai", workspaceId = workspace.id)
                }) {
                    Text(UiText.aiControlFor(workspace.name))
                }
            }
        }
        // Control bar
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StatusPill(
                label = if (state.surfaceFrameTier == "server") UiText.snapshot_mode else state.surfaceFrameTier,
                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            )
            StatusPill(
                label = when (surface.controlMode) {
                    "human" -> UiText.manual_control
                    "ai" -> UiText.ai_in_control
                    else -> UiText.view_only
                },
                containerColor = when (surface.controlMode) {
                    "human" -> semantic.successContainer
                    "ai" -> semantic.warningBg
                    else -> MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = when (surface.controlMode) {
                    "human" -> semantic.success
                    "ai" -> semantic.warningAccent
                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
            Spacer(Modifier.weight(1f))
            if (!holdingHuman && surface.leaseHolder != "ai") {
                FilledTonalButton(onClick = { client.grantSurfaceLease(surface.hostId, surface.id, "human") }) {
                    Icon(Icons.Rounded.PanTool, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(UiText.take_control)
                }
            } else {
                Button(
                    onClick = { client.revokeSurfaceLease(surface.hostId, surface.id, surface.leaseId) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                ) {
                    Icon(Icons.Rounded.StopCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(UiText.release)
                }
            }
        }

        state.surfaceError?.let { err ->
            Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }

        // Viewport frame + overlay canvas
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .background(Color.Black, BloomShape(18.dp)),
            contentAlignment = Alignment.Center,
        ) {
            if (bitmap == null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp)
                    Text(UiText.waiting_for_the_first_frame, color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodySmall)
                }
            } else {
                val coordW = if (surface.width > 0) surface.width else if (state.surfaceFrameWidth > 0) state.surfaceFrameWidth else bitmap.width
                val coordH = if (surface.height > 0) surface.height else if (state.surfaceFrameHeight > 0) state.surfaceFrameHeight else bitmap.height
                val epoch = state.surfaceGeometryEpoch
                Box(
                    modifier = Modifier
                        .aspectRatio(aspect)
                        .fillMaxWidth()
                        .onSizeChanged { canvasSize = it }
                        .pointerInput(holdingHuman, surface.leaseId, canvasSize, coordW, coordH, epoch) {
                            if (!holdingHuman || canvasSize.width == 0 || canvasSize.height == 0) return@pointerInput
                            detectTapGestures { offset ->
                                val (x, y) = mapCanvasToSurfacePoint(
                                    offset.x, offset.y, canvasSize.width, canvasSize.height, coordW, coordH,
                                )
                                client.sendHumanInput(
                                    surface.hostId,
                                    surface.id,
                                    surface.leaseId!!,
                                    JSONObject().put("type", "click").put("x", x).put("y", y),
                                    geometryEpoch = epoch,
                                )
                                client.requestSurfaceSnapshot(surface.hostId, surface.id)
                            }
                        }
                        .pointerInput(holdingHuman, surface.leaseId, canvasSize, coordW, coordH, epoch) {
                            if (!holdingHuman || canvasSize.width == 0 || canvasSize.height == 0) return@pointerInput
                            var start = Offset.Zero
                            var end = Offset.Zero
                            detectDragGestures(
                                onDragStart = { start = it; end = it },
                                onDrag = { change, _ -> end = change.position },
                                onDragEnd = {
                                    val (x1, y1) = mapCanvasToSurfacePoint(
                                        start.x, start.y, canvasSize.width, canvasSize.height, coordW, coordH,
                                    )
                                    val (x2, y2) = mapCanvasToSurfacePoint(
                                        end.x, end.y, canvasSize.width, canvasSize.height, coordW, coordH,
                                    )
                                    client.sendHumanInput(
                                        surface.hostId,
                                        surface.id,
                                        surface.leaseId!!,
                                        JSONObject().put("type", "swipe")
                                            .put("x1", x1).put("y1", y1)
                                            .put("x2", x2).put("y2", y2)
                                            .put("durationMs", 280),
                                        geometryEpoch = epoch,
                                    )
                                    client.requestSurfaceSnapshot(surface.hostId, surface.id)
                                },
                            )
                        },
                ) {
                    Image(
                        bitmap = bitmap.asImageBitmap(),
                        contentDescription = surface.title,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                    )
                    // Overlay rects / action indicators mapped from surface pixels OR normalized [0..1]
                    val accent = MaterialTheme.colorScheme.primary
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        state.surfaceOverlays.forEach { ov ->
                            if (ov.rectX != null && ov.rectY != null && ov.rectW != null && ov.rectH != null) {
                                val normalized = isNormalizedOverlay(ov.rectX, ov.rectY, ov.rectW, ov.rectH)
                                val left = mapOverlayCoord(ov.rectX, coordW, size.width, normalized)
                                val top = mapOverlayCoord(ov.rectY, coordH, size.height, normalized)
                                val w = mapOverlayCoord(ov.rectW, coordW, size.width, normalized)
                                val h = mapOverlayCoord(ov.rectH, coordH, size.height, normalized)
                                drawRect(
                                    color = accent.copy(alpha = 0.85f),
                                    topLeft = Offset(left, top),
                                    size = Size(w, h),
                                    style = Stroke(width = 2.dp.toPx()),
                                )
                            }
                            if (ov.pointX != null && ov.pointY != null) {
                                val normalized = isNormalizedOverlay(ov.pointX, ov.pointY)
                                val px = mapOverlayCoord(ov.pointX, coordW, size.width, normalized)
                                val py = mapOverlayCoord(ov.pointY, coordH, size.height, normalized)
                                drawCircle(
                                    color = accent.copy(alpha = 0.65f),
                                    radius = 12.dp.toPx(),
                                    center = Offset(px, py),
                                    style = Stroke(width = 2.dp.toPx()),
                                )
                                if (ov.endX != null && ov.endY != null) {
                                    val ex = mapOverlayCoord(ov.endX, coordW, size.width, normalized)
                                    val ey = mapOverlayCoord(ov.endY, coordH, size.height, normalized)
                                    drawLine(
                                        color = accent.copy(alpha = 0.75f),
                                        start = Offset(px, py),
                                        end = Offset(ex, ey),
                                        strokeWidth = 2.dp.toPx(),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Human input bar when holding control lease
        if (holdingHuman) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilledTonalIconButton(onClick = {
                    client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "nav").put("action", "back"), geometryEpoch = state.surfaceGeometryEpoch)
                }) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = UiText.back) }
                FilledTonalIconButton(onClick = {
                    client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "nav").put("action", "home"), geometryEpoch = state.surfaceGeometryEpoch)
                }) { Icon(Icons.Rounded.Home, contentDescription = UiText.home_label) }
                OutlinedTextField(
                    value = textInput,
                    onValueChange = { textInput = it },
                    placeholder = { Text(UiText.send_text) },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                FilledTonalButton(
                    enabled = textInput.isNotEmpty(),
                    onClick = {
                        client.sendHumanInput(surface.hostId, surface.id, surface.leaseId!!, JSONObject().put("type", "text").put("text", textInput), geometryEpoch = state.surfaceGeometryEpoch)
                        textInput = ""
                        client.requestSurfaceSnapshot(surface.hostId, surface.id)
                    },
                ) { Text(UiText.type) }
            }
        }
    }
}

internal fun mapCanvasToSurfacePoint(
    canvasX: Float,
    canvasY: Float,
    canvasWidth: Int,
    canvasHeight: Int,
    surfaceWidth: Int,
    surfaceHeight: Int,
): Pair<Double, Double> {
    if (canvasWidth <= 0 || canvasHeight <= 0 || surfaceWidth <= 0 || surfaceHeight <= 0) return 0.0 to 0.0
    val x = ((canvasX.toDouble() / canvasWidth) * surfaceWidth).coerceIn(0.0, (surfaceWidth - 1).coerceAtLeast(0).toDouble())
    val y = ((canvasY.toDouble() / canvasHeight) * surfaceHeight).coerceIn(0.0, (surfaceHeight - 1).coerceAtLeast(0).toDouble())
    return x to y
}

internal fun isNormalizedOverlay(vararg values: Float): Boolean =
    values.isNotEmpty() && values.all { it in 0f..1f }

internal fun mapOverlayCoord(value: Float, surfaceDim: Int, canvasDim: Float, normalized: Boolean): Float = when {
    normalized -> value * canvasDim
    surfaceDim > 0 -> (value / surfaceDim.toFloat()) * canvasDim
    else -> 0f
}
