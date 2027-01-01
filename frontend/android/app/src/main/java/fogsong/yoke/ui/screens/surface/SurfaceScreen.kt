package fogsong.yoke.ui.screens.surface

import fogsong.yoke.core.UiText
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import fogsong.yoke.logic.CenterClient
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import fogsong.yoke.surface.watchRemoteSurface
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.RemoteSurfaceInfo
import androidx.compose.ui.draw.rotate
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.SettingsIconBadge
import fogsong.yoke.ui.theme.StatusPill
import fogsong.yoke.ui.theme.bloomSplicedShape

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
    state: CenterUiState,
    client: CenterClient,
    imageLoader: fogsong.yoke.data.media.ImageLoader,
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
    LaunchedEffect(state.connected, state.surfaceWatchRevision, activeSurface?.hostId, activeSurface?.id, activeSurface?.available,
        activeSurface?.projection, activeSurface?.stream, lifecycle) {
        val target = activeSurface ?: return@LaunchedEffect
        if (!state.connected || !target.available ||
            (target.projection != null && target.projection != "active")) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            watchRemoteSurface(context, client, target)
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
            fogsong.yoke.ui.screens.files.FilesScreen(
                root.id, root.name, root.project, null, root.path.takeIf { root.device }, 0, client, imageLoader,
                deviceBrowser = root.device,
                onDownload = { url, name, size -> onDownload(url, name, root.name, size) },
                onBack = { selectedRoot = null },
            )
            return
        }
    }
    if (deviceId == null && activeSurface != null) {
        val appearanceStore = remember(context) { fogsong.yoke.app.NativeAppContainer.get(context).appearanceStore }
        val prefs by appearanceStore.state.collectAsState()
        LiveViewportPane(
            surface = activeSurface,
            state = state,
            client = client,
            modifier = Modifier.fillMaxSize(),
            autoTakeover = prefs.autoTakeoverRemote,
            onToggleAutoTakeover = { enabled ->
                appearanceStore.update { it.copy(autoTakeoverRemote = enabled) }
            },
        ) {
            viewModel.unwatch(activeSurface.hostId, activeSurface.id)
        }
        return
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
                text = if (deviceId != null) host?.label ?: UiText.device_files else UiText.devices_and_screens,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Surface(
                onClick = viewModel::listSurfaces,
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
        } else {
            SurfaceDeviceList(
                state = state,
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
    onBrowse: (String) -> Unit,
    onSelect: (RemoteSurfaceInfo) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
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
