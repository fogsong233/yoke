package fogsong.yoke.ui.screens.drawer

import android.widget.Toast
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.download.DownloadEntry
import fogsong.yoke.data.download.DownloadFileHelper
import fogsong.yoke.data.download.DownloadStatus
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.DirEntryItem
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomFileIcon
import fogsong.yoke.ui.screens.files.ChangeTreeRow
import fogsong.yoke.ui.screens.files.ChangesTreeEngine
import fogsong.yoke.ui.screens.files.childPath
import fogsong.yoke.ui.screens.surface.DeviceRoot
import fogsong.yoke.ui.screens.surface.deviceRoots
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.StatusPill
import fogsong.yoke.ui.theme.bloomPressScale
import fogsong.yoke.ui.theme.bloomSplicedShape
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch

/**
 * Hoisted Drawer UI state surviving drawer close/open and conversation switches:
 * preserves scroll positions for all 5 embedded panels plus per-workspace expanded folders.
 */
@Stable
internal class DrawerSessionCache {
    val sessionsListState = LazyListState()
    val devicesListState = LazyListState()
    val filesListState = LazyListState()
    val changesListState = LazyListState()
    val downloadsListState = LazyListState()

    private val expandedDirsByWorkspace = HashMap<String, SnapshotStateMap<String, Boolean>>()
    private val closedChangesByWorkspace = HashMap<String, SnapshotStateMap<String, Boolean>>()

    fun expandedDirsFor(workspaceId: String): SnapshotStateMap<String, Boolean> =
        expandedDirsByWorkspace.getOrPut(workspaceId) { mutableStateMapOf() }

    fun closedChangesFor(workspaceId: String): SnapshotStateMap<String, Boolean> =
        closedChangesByWorkspace.getOrPut(workspaceId) { mutableStateMapOf() }
}

/**
 * Retained state holder for the embedded Files directory tree in the drawer so expanded
 * folders and loaded directory children survive rotary switching and hydrate in 0 ms from
 * [CenterClient.contentCache].
 */
@Stable
internal class DrawerFilesTreeState {
    var workspaceId by mutableStateOf<String?>(null)
    val dirEntries = mutableStateMapOf<String, List<DirEntryItem>>()
    val loadingDirs = mutableStateMapOf<String, Boolean>()
    var rootError by mutableStateOf<String?>(null)
    var reloadTick by mutableIntStateOf(0)

    fun hydrateFromCache(
        nextWsId: String?,
        client: CenterClient?,
        expandedDirs: Map<String, Boolean>,
    ) {
        if (workspaceId != nextWsId) {
            workspaceId = nextWsId
            dirEntries.clear()
            loadingDirs.clear()
            rootError = null
        }
        if (nextWsId == null || client == null) return
        if (!dirEntries.containsKey(".")) {
            client.peekCachedFile(nextWsId, ".")?.takeIf { it.error == null }?.let { cached ->
                dirEntries["."] = cached.entries
            }
        }
        for ((dirPath, expanded) in expandedDirs) {
            if (expanded && !dirEntries.containsKey(dirPath)) {
                client.peekCachedFile(nextWsId, dirPath)?.takeIf { it.error == null }?.let { cached ->
                    dirEntries[dirPath] = cached.entries
                }
            }
        }
    }

    fun refresh() {
        rootError = null
        reloadTick += 1
    }
}

/**
 * Retained state holder for the embedded Changes tree in the drawer, backed by
 * [CenterClient.contentCache] for instant 0 ms hydration and stale-while-revalidate refresh.
 */
@Stable
internal class DrawerChangesTreeState {
    var workspaceId by mutableStateOf<String?>(null)
    var files by mutableStateOf<List<GitChangedFile>>(emptyList())
    var against by mutableStateOf("")
    var top by mutableStateOf("")
    var branch by mutableStateOf<String?>(null)
    var base by mutableStateOf<String?>(null)
    var truncated by mutableStateOf(false)
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var loaded by mutableStateOf(false)
    var reloadTick by mutableIntStateOf(0)

    fun hydrateFromCache(nextWsId: String?, client: CenterClient?) {
        val changed = workspaceId != nextWsId
        if (changed) {
            workspaceId = nextWsId
            files = emptyList()
            against = ""
            top = ""
            branch = null
            base = null
            truncated = false
            loading = false
            error = null
            loaded = false
        }
        if (nextWsId == null || client == null) return
        val cached = client.peekCachedDiffList(nextWsId) ?: return
        if (!loaded || changed) {
            files = cached.files
            against = cached.against
            top = cached.top
            branch = cached.branch
            base = cached.base
            truncated = cached.truncated
            loaded = true
            error = null
        }
    }

    fun refresh() {
        error = null
        reloadTick += 1
    }
}

internal enum class DrawerDownloadFilter(private val display: () -> String) {
    ALL({ UiText.all_label }),
    ACTIVE({ UiText.downloading }),
    DONE({ UiText.completed }),
    PENDING({ UiText.pending_label });

    val label: String get() = display()
}

private data class FlatFileTreeRow(
    val path: String,
    val name: String,
    val isDir: Boolean,
    val size: Long,
    val depth: Int,
)

private fun flattenDrawerFileTree(
    dirEntries: Map<String, List<DirEntryItem>>,
    expandedDirs: Map<String, Boolean>,
): List<FlatFileTreeRow> {
    val out = ArrayList<FlatFileTreeRow>()
    fun walk(parent: String, depth: Int) {
        val entries = dirEntries[parent].orEmpty()
            .sortedWith(compareByDescending<DirEntryItem> { it.isDir }.thenBy { it.name.lowercase() })
        for (entry in entries) {
            val fullPath = childPath(parent, entry.name)
            out.add(FlatFileTreeRow(fullPath, entry.name, entry.isDir, entry.size, depth))
            if (entry.isDir && expandedDirs[fullPath] == true) {
                walk(fullPath, depth + 1)
            }
        }
    }
    walk(".", 0)
    return out
}

/**
 * Panel 1: Embedded Devices panel (online/offline devices, CPU/Mem metrics, workspace switcher,
 * Live Screen -> Stage tab, Device Files -> Stage tab).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DrawerDevicesPanel(
    state: CenterUiState,
    activeWorkspaceId: String?,
    listState: LazyListState,
    client: CenterClient?,
    isActive: Boolean = true,
    onSelectWorkspace: (String) -> Unit,
    onOpenScreen: (RemoteSurfaceInfo) -> Unit,
    onOpenDeviceRoot: (DeviceRoot) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current

    LaunchedEffect(isActive, state.connected, client) {
        if (isActive && state.connected) client?.listSurfaces()
    }

    Column(Modifier.fillMaxSize()) {
        DrawerSubpanelHeader(
            title = UiText.devices,
            subtitle = UiText.online_nodes(state.hosts.count { state.connected && it.connected }),
            onRefresh = if (client != null && state.connected) {
                { client.listSurfaces() }
            } else null,
        )

        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(start = 12.dp, end = 18.dp, top = 4.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (state.hosts.isEmpty()) {
                item(key = "no_devices") {
                    Text(
                        text = UiText.no_devices_connected_to_this_center,
                        style = MaterialTheme.typography.bodyMedium,
                        color = bloom.dim,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 20.dp),
                    )
                }
            } else {
                items(state.hosts, key = { "dev_${it.id}" }) { host ->
                    val online = state.connected && host.connected
                    val hostWorkspaces = remember(state.workspaces, host.id) {
                        state.workspaces
                            .filter { !it.isArchived && it.hostId == host.id }
                            .sortedByDescending { it.sortTimestamp }
                    }
                    val hostSurfaces = remember(state.surfaces, host.id) {
                        state.surfaces.filter { it.hostId == host.id }
                    }
                    val roots = remember(state, host.id) { state.deviceRoots(host.id) }
                    val primaryFileRoot = roots.firstOrNull { it.device } ?: roots.firstOrNull()

                    Surface(
                        shape = BloomShape(14.dp),
                        color = bloom.pane,
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, bloom.rule, BloomShape(14.dp)),
                    ) {
                        Column(
                            modifier = Modifier.padding(11.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .clip(BloomShape(13.dp))
                                        .background(if (online) bloom.sel else bloom.soft),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        imageVector = if (host.codexOnly) Icons.Rounded.PhoneAndroid else Icons.Rounded.Computer,
                                        contentDescription = null,
                                        tint = if (online) bloom.selink else bloom.dim,
                                        modifier = Modifier.size(19.dp),
                                    )
                                }
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(
                                        text = host.label,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val meta = buildList {
                                        add(host.id)
                                        host.metrics?.let { m ->
                                            add("CPU ${m.cpuUsage.toInt()}%")
                                            if (m.memTotal > 0L) {
                                                val usedGb = m.memUsed / (1024.0 * 1024.0 * 1024.0)
                                                val totGb = m.memTotal / (1024.0 * 1024.0 * 1024.0)
                                                add(String.format(Locale.US, "%.1f/%.1fG", usedGb, totGb))
                                            }
                                        }
                                    }.joinToString(" · ")
                                    Text(
                                        text = meta,
                                        fontSize = 11.5.sp,
                                        color = bloom.dim,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                StatusPill(
                                    label = if (online) UiText.online_label else UiText.offline,
                                    containerColor = if (online) semantic.successContainer else bloom.soft,
                                    contentColor = if (online) bloom.ok else bloom.dim,
                                )
                            }

                            // Action chips: Live Screens + Device Files
                            if (online && (hostSurfaces.isNotEmpty() || primaryFileRoot != null)) {
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    hostSurfaces.forEach { surf ->
                                        Surface(
                                            onClick = { onOpenScreen(surf) },
                                            shape = BloomShape(14.dp),
                                            color = bloom.sel,
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Rounded.Visibility,
                                                    contentDescription = null,
                                                    tint = bloom.selink,
                                                    modifier = Modifier.size(14.dp),
                                                )
                                                Text(
                                                    text = surf.title.ifBlank { UiText.live_screen },
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    color = bloom.selink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                    if (primaryFileRoot != null) {
                                        Surface(
                                            onClick = { onOpenDeviceRoot(primaryFileRoot) },
                                            shape = BloomShape(14.dp),
                                            color = bloom.soft,
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                BloomArtIcon("folder_open", size = 14.dp, tint = bloom.strong)
                                                Text(
                                                    text = UiText.browse_files,
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    color = bloom.strong,
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            // Workspaces hosted on this device
                            if (hostWorkspaces.isNotEmpty()) {
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    hostWorkspaces.take(6).forEachIndexed { idx, ws ->
                                        val selected = ws.id == activeWorkspaceId
                                        Surface(
                                            onClick = { onSelectWorkspace(ws.id) },
                                            shape = bloomSplicedShape(idx, hostWorkspaces.take(6).size, outer = 14.dp, inner = 4.dp),
                                            color = if (selected) bloom.sel else bloom.soft,
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                                            ) {
                                                BloomArtIcon(
                                                    name = if (ws.view != null) "view_quilt" else if (ws.projectLink != null) "view_kanban" else "folder_open",
                                                    size = 15.dp,
                                                    tint = if (selected) bloom.selink else bloom.strong,
                                                )
                                                Text(
                                                    text = ws.name,
                                                    fontSize = 13.sp,
                                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                                    color = if (selected) bloom.selink else bloom.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.weight(1f),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Panel 2: Embedded Workspace Files directory tree synced to the active conversation's workspace.
 */
@Composable
internal fun DrawerFilesPanel(
    workspace: WorkspaceInfo?,
    connected: Boolean,
    client: CenterClient?,
    treeState: DrawerFilesTreeState,
    expandedDirs: SnapshotStateMap<String, Boolean>,
    listState: LazyListState,
    isActive: Boolean = true,
    activeFilePath: String? = null,
    bindableProject: ProjectInfo? = null,
    onBindFolder: ((ProjectInfo) -> Unit)? = null,
    onOpenFile: (workspaceId: String, workspaceName: String, path: String) -> Unit,
    onGoToSessions: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val scope = rememberCoroutineScope()
    val hasWorkspace = workspace != null && !workspace.task && workspace.view?.mode != "standalone"
    val targetWsId = if (hasWorkspace) workspace?.id else null

    // Synchronous 0 ms cache hydration before first paint — prevents spinner flash on drawer reopen!
    treeState.hydrateFromCache(targetWsId, client, expandedDirs)

    LaunchedEffect(isActive, targetWsId, connected, treeState.reloadTick, client) {
        val ws = workspace ?: return@LaunchedEffect
        if (!isActive || !hasWorkspace || !connected || client == null) return@LaunchedEffect
        val force = treeState.reloadTick > 0
        if (!force && treeState.dirEntries.containsKey(".") && client.isCachedFileFresh(ws.id, ".")) {
            return@LaunchedEffect
        }
        if (!treeState.dirEntries.containsKey(".")) {
            treeState.loadingDirs["."] = true
        }
        treeState.rootError = null
        val res = client.fetchFile(ws.id, ".", forceRefresh = force)
        treeState.loadingDirs.remove(".")
        if (res.error != null) {
            if (!treeState.dirEntries.containsKey(".") || force) {
                treeState.rootError = res.error
            }
        } else {
            treeState.dirEntries["."] = res.entries
            // Also refresh any currently expanded subdirectories on manual refresh or if missing.
            val expandedPaths = expandedDirs.entries.filter { it.value }.map { it.key }
            for (dirPath in expandedPaths) {
                if (force || !treeState.dirEntries.containsKey(dirPath)) {
                    val sub = client.fetchFile(ws.id, dirPath, forceRefresh = force)
                    if (sub.error == null) {
                        treeState.dirEntries[dirPath] = sub.entries
                    }
                }
            }
        }
    }

    if (!hasWorkspace) {
        DrawerNoWorkspaceEmptyState(
            title = UiText.no_workspace,
            subtitle = bindableProject?.let { UiText.no_workspace_bind_hint(it.name) } ?: UiText.no_workspace_files_hint,
            onBindFolder = bindableProject?.let { p -> onBindFolder?.let { cb -> { cb(p) } } },
            onGoToSessions = onGoToSessions,
        )
        return
    }
    val activeWorkspace = workspace!!

    val rows = remember(treeState.dirEntries.toMap(), expandedDirs.toMap()) {
        flattenDrawerFileTree(treeState.dirEntries, expandedDirs)
    }

    Column(Modifier.fillMaxSize()) {
        DrawerSubpanelHeader(
            title = UiText.files,
            subtitle = activeWorkspace.name,
            onRefresh = { treeState.refresh() },
        )

        when {
            treeState.loadingDirs["."] == true && rows.isEmpty() -> {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent, modifier = Modifier.size(28.dp))
                }
            }
            treeState.rootError != null && rows.isEmpty() -> {
                DrawerInlineError(treeState.rootError.orEmpty()) { treeState.refresh() }
            }
            rows.isEmpty() -> {
                Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
                    Text(UiText.empty_folder, color = bloom.dim, style = MaterialTheme.typography.bodyMedium)
                }
            }
            else -> {
                val guideColor = bloom.rule.copy(alpha = 0.7f)
                LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(start = 6.dp, end = 10.dp, top = 4.dp, bottom = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    itemsIndexed(rows, key = { _, r -> r.path }) { _, row ->
                        val interaction = remember { MutableInteractionSource() }
                        val expanded = expandedDirs[row.path] == true
                        val loadingDir = treeState.loadingDirs[row.path] == true
                        val selected = !row.isDir && activeFilePath != null && activeFilePath == row.path
                        val stepDp = 14.dp
                        val clampedDepth = row.depth.coerceAtMost(5)
                        val indent = stepDp * clampedDepth
                        val caretRot by animateFloatAsState(
                            targetValue = if (expanded) 90f else 0f,
                            animationSpec = tween(180, easing = BloomEase),
                            label = "drawer_file_caret",
                        )
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 36.dp)
                                .clip(BloomShape(8.dp))
                                .background(if (selected) bloom.sel else Color.Transparent)
                                .drawBehind {
                                    if (clampedDepth > 0) {
                                        val stepPx = stepDp.toPx()
                                        val baseOffsetPx = 15.dp.toPx()
                                        for (level in 0 until clampedDepth) {
                                            val x = baseOffsetPx + level * stepPx
                                            drawLine(
                                                color = guideColor,
                                                start = Offset(x, 0f),
                                                end = Offset(x, size.height),
                                                strokeWidth = 1.dp.toPx(),
                                            )
                                        }
                                    }
                                }
                                .clickable(
                                    interactionSource = interaction,
                                    indication = null,
                                ) {
                                    if (row.isDir) {
                                        val next = !expanded
                                        expandedDirs[row.path] = next
                                        if (next && client != null) {
                                            val cachedSub = client.peekCachedFile(activeWorkspace.id, row.path)
                                            if (cachedSub != null && cachedSub.error == null) {
                                                treeState.dirEntries[row.path] = cachedSub.entries
                                            }
                                            val needsFetch = connected && (
                                                !treeState.dirEntries.containsKey(row.path) ||
                                                    !client.isCachedFileFresh(activeWorkspace.id, row.path)
                                                )
                                            if (needsFetch) {
                                                scope.launch {
                                                    if (!treeState.dirEntries.containsKey(row.path)) {
                                                        treeState.loadingDirs[row.path] = true
                                                    }
                                                    val res = client.fetchFile(activeWorkspace.id, row.path)
                                                    treeState.loadingDirs.remove(row.path)
                                                    if (res.error == null) {
                                                        treeState.dirEntries[row.path] = res.entries
                                                    }
                                                }
                                            }
                                        }
                                    } else {
                                        onOpenFile(activeWorkspace.id, activeWorkspace.name, row.path)
                                    }
                                }
                                .padding(start = 8.dp + indent, end = 10.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (row.isDir) {
                                if (loadingDir) {
                                    CircularProgressIndicator(
                                        strokeWidth = 1.6.dp,
                                        color = bloom.accent,
                                        modifier = Modifier.size(13.dp),
                                    )
                                } else {
                                    BloomArtIcon(
                                        name = "drawer_arrow",
                                        size = 13.dp,
                                        tint = bloom.dim,
                                        modifier = Modifier.rotate(caretRot),
                                    )
                                }
                            } else {
                                Spacer(Modifier.width(13.dp))
                            }
                            BloomFileIcon(name = row.name, isDir = row.isDir)
                            Text(
                                text = row.name,
                                fontSize = 13.5.sp,
                                fontWeight = when {
                                    selected -> FontWeight.SemiBold
                                    row.isDir -> FontWeight.Medium
                                    else -> FontWeight.Normal
                                },
                                color = if (selected) bloom.selink else bloom.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (!row.isDir && row.size > 0L) {
                                Text(
                                    text = DownloadFileHelper.formatBytes(row.size),
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 10.5.sp,
                                    color = if (selected) bloom.selink.copy(alpha = 0.72f) else bloom.mute,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Panel 3: Embedded Git Changes directory tree reusing [ChangesTreeEngine].
 */
@Composable
internal fun DrawerChangesPanel(
    workspace: WorkspaceInfo?,
    connected: Boolean,
    client: CenterClient?,
    changesState: DrawerChangesTreeState,
    closedFolders: SnapshotStateMap<String, Boolean>,
    listState: LazyListState,
    isActive: Boolean = true,
    activeDiffPath: String? = null,
    bindableProject: ProjectInfo? = null,
    onBindFolder: ((ProjectInfo) -> Unit)? = null,
    onOpenDiff: (workspaceId: String, file: GitChangedFile, against: String) -> Unit,
    onGoToSessions: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val hasWorkspace = workspace != null && !workspace.task && workspace.view?.mode != "standalone"
    val targetWsId = if (hasWorkspace) workspace?.id else null

    // Synchronous 0 ms cache hydration before first paint!
    changesState.hydrateFromCache(targetWsId, client)

    LaunchedEffect(isActive, targetWsId, workspace?.git, connected, changesState.reloadTick, client) {
        val ws = workspace ?: return@LaunchedEffect
        if (!isActive || !hasWorkspace || !connected || client == null) return@LaunchedEffect
        val force = changesState.reloadTick > 0
        if (!force && changesState.loaded && client.isCachedDiffListFresh(ws.id)) {
            return@LaunchedEffect
        }
        if (!changesState.loaded) {
            changesState.loading = true
        }
        changesState.error = null
        client.fetchDiffList(ws.id, forceRefresh = force).onSuccess { res ->
            changesState.files = res.files
            changesState.against = res.against
            changesState.top = res.top
            changesState.branch = res.branch
            changesState.base = res.base
            changesState.truncated = res.truncated
            changesState.loaded = true
        }.onFailure { err ->
            if (!changesState.loaded || force) {
                changesState.error = err.message ?: UiText.cannot_load_changes
            }
        }
        changesState.loading = false
    }

    if (!hasWorkspace) {
        DrawerNoWorkspaceEmptyState(
            title = UiText.no_workspace,
            subtitle = bindableProject?.let { UiText.no_workspace_bind_hint(it.name) } ?: UiText.no_workspace_changes_hint,
            onBindFolder = bindableProject?.let { p -> onBindFolder?.let { cb -> { cb(p) } } },
            onGoToSessions = onGoToSessions,
        )
        return
    }
    val activeWorkspace = workspace!!

    val changeTree = remember(changesState.files) { ChangesTreeEngine.buildTree(changesState.files) }
    val closedSet = closedFolders.entries.asSequence().filter { it.value }.map { it.key }.toSet()
    val visibleRows = remember(changeTree, closedSet) {
        ChangesTreeEngine.flattenVisible(changeTree, closedSet)
    }
    val totalAdded = remember(changesState.files) { changesState.files.sumOf { it.added ?: 0 } }
    val totalRemoved = remember(changesState.files) { changesState.files.sumOf { it.removed ?: 0 } }

    Column(Modifier.fillMaxSize()) {
        DrawerSubpanelHeader(
            title = UiText.changes,
            subtitle = listOfNotNull(
                changesState.branch ?: activeWorkspace.git?.branch,
                if (changesState.files.isNotEmpty()) "${changesState.files.size}" else null,
            ).joinToString(" · ").ifBlank { activeWorkspace.name },
            onRefresh = { changesState.refresh() },
            trailing = if (changesState.files.isNotEmpty()) {
                {
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = "+$totalAdded",
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFamily = FontFamily.Monospace,
                            color = semantic.diffAddText,
                        )
                        Text(
                            text = "−$totalRemoved",
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFamily = FontFamily.Monospace,
                            color = semantic.diffRemoveText,
                        )
                    }
                }
            } else null,
        )

        when {
            changesState.loading && changesState.files.isEmpty() -> {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent, modifier = Modifier.size(28.dp))
                }
            }
            changesState.error != null && changesState.files.isEmpty() -> {
                DrawerInlineError(changesState.error.orEmpty()) { changesState.refresh() }
            }
            changesState.files.isEmpty() -> {
                Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
                    Text(UiText.no_changes, color = bloom.dim, style = MaterialTheme.typography.bodyMedium)
                }
            }
            else -> {
                val guideColor = bloom.rule.copy(alpha = 0.7f)
                LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(start = 6.dp, end = 10.dp, top = 4.dp, bottom = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    itemsIndexed(visibleRows, key = { _, row -> row.key }) { _, row ->
                        val stepDp = 14.dp
                        val clampedDepth = row.depth.coerceAtMost(4)
                        val indent = stepDp * clampedDepth
                        val interaction = remember { MutableInteractionSource() }
                        when (row) {
                            is ChangeTreeRow.Folder -> {
                                val isClosed = row.dir.path in closedSet
                                val caretRot by animateFloatAsState(
                                    targetValue = if (isClosed) 0f else 90f,
                                    animationSpec = tween(180, easing = BloomEase),
                                    label = "drawer_chg_caret",
                                )
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 34.dp)
                                        .clip(BloomShape(8.dp))
                                        .drawBehind {
                                            if (clampedDepth > 0) {
                                                val stepPx = stepDp.toPx()
                                                val baseOffsetPx = 15.dp.toPx()
                                                for (level in 0 until clampedDepth) {
                                                    val x = baseOffsetPx + level * stepPx
                                                    drawLine(
                                                        color = guideColor,
                                                        start = Offset(x, 0f),
                                                        end = Offset(x, size.height),
                                                        strokeWidth = 1.dp.toPx(),
                                                    )
                                                }
                                            }
                                        }
                                        .clickable(interactionSource = interaction, indication = null) {
                                            if (isClosed) closedFolders.remove(row.dir.path)
                                            else closedFolders[row.dir.path] = true
                                        }
                                        .padding(start = 8.dp + indent, end = 10.dp, top = 5.dp, bottom = 5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    BloomArtIcon("drawer_arrow", size = 13.dp, tint = bloom.dim, modifier = Modifier.rotate(caretRot))
                                    BloomFileIcon(name = row.dir.name, isDir = true)
                                    Text(
                                        text = row.dir.name,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = bloom.dim,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            }
                            is ChangeTreeRow.File -> {
                                val f = row.file
                                val selected = activeDiffPath != null && activeDiffPath == f.path
                                val statusColor = when (f.statusLetter) {
                                    "A", "U" -> semantic.diffAddText
                                    "D" -> semantic.diffRemoveText
                                    else -> bloom.accent
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 36.dp)
                                        .clip(BloomShape(8.dp))
                                        .background(if (selected) bloom.sel else Color.Transparent)
                                        .drawBehind {
                                            if (clampedDepth > 0) {
                                                val stepPx = stepDp.toPx()
                                                val baseOffsetPx = 15.dp.toPx()
                                                for (level in 0 until clampedDepth) {
                                                    val x = baseOffsetPx + level * stepPx
                                                    drawLine(
                                                        color = guideColor,
                                                        start = Offset(x, 0f),
                                                        end = Offset(x, size.height),
                                                        strokeWidth = 1.dp.toPx(),
                                                    )
                                                }
                                            }
                                        }
                                        .clickable(interactionSource = interaction, indication = null) {
                                            onOpenDiff(activeWorkspace.id, f, changesState.against)
                                        }
                                        .padding(start = 8.dp + indent, end = 10.dp, top = 6.dp, bottom = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                                ) {
                                    if (clampedDepth > 0) Spacer(Modifier.width(13.dp))
                                    BloomFileIcon(name = row.displayName, isDir = f.path.endsWith("/"))
                                    Text(
                                        text = row.displayName,
                                        fontSize = 13.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (selected) bloom.selink else bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        if (f.added == null && f.removed == null) {
                                            Text(UiText.binary, fontSize = 10.5.sp, color = bloom.mute)
                                        } else {
                                            f.added?.takeIf { it > 0 }?.let {
                                                Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                            }
                                            f.removed?.takeIf { it > 0 }?.let {
                                                Text("−$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                            }
                                        }
                                        Text(
                                            text = f.statusLetter,
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = statusColor,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Panel 4: Embedded Downloads manager reusing [DownloadStore].
 */
@Composable
internal fun DrawerDownloadsPanel(
    downloads: List<DownloadEntry>,
    downloadStore: DownloadStore?,
    listState: LazyListState,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val context = LocalContext.current
    var filter by remember { mutableStateOf(DrawerDownloadFilter.ALL) }
    var confirmClear by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<DownloadEntry?>(null) }

    val filtered = remember(downloads, filter) {
        when (filter) {
            DrawerDownloadFilter.ALL -> downloads
            DrawerDownloadFilter.ACTIVE -> downloads.filter { it.isActive }
            DrawerDownloadFilter.DONE -> downloads.filter { it.status == DownloadStatus.COMPLETED }
            DrawerDownloadFilter.PENDING -> downloads.filter {
                it.status == DownloadStatus.FAILED || it.status == DownloadStatus.PAUSED || it.status == DownloadStatus.CANCELLED
            }
        }
    }
    val completedBytes = remember(downloads) {
        downloadStore?.totalCompletedBytes()
            ?: downloads.filter { it.status == DownloadStatus.COMPLETED }.sumOf {
                if (it.totalBytes > 0L) it.totalBytes else it.downloadedBytes
            }
    }
    val activeCount = remember(downloads) { downloads.count { it.isActive } }
    val hasFinished = remember(downloads) { downloads.any { !it.isActive } }

    Column(Modifier.fillMaxSize()) {
        DrawerSubpanelHeader(
            title = UiText.downloads,
            subtitle = UiText.entries(downloads.size) +
                (if (activeCount > 0) UiText.active(activeCount) else "") +
                " · ${DownloadFileHelper.formatBytes(completedBytes)}",
            trailing = if (hasFinished && downloadStore != null) {
                {
                    Surface(
                        onClick = { confirmClear = true },
                        shape = CircleShape,
                        color = bloom.soft,
                    ) {
                        Text(
                            text = UiText.clear,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.dim,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        )
                    }
                }
            } else null,
        )

        LazyRow(
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(DrawerDownloadFilter.entries) { item ->
                val selected = filter == item
                Surface(
                    onClick = { filter = item },
                    shape = CircleShape,
                    color = if (selected) bloom.sel else bloom.pane,
                ) {
                    Text(
                        text = item.label,
                        fontSize = 12.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        color = if (selected) bloom.selink else bloom.dim,
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                    )
                }
            }
        }

        if (filtered.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BloomArtIcon("download", size = 34.dp, tint = bloom.mute)
                    Text(
                        text = if (downloads.isEmpty()) UiText.no_downloads_yet else UiText.no_entries_match_this_filter,
                        style = MaterialTheme.typography.bodyMedium,
                        color = bloom.dim,
                    )
                }
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(start = 12.dp, end = 18.dp, top = 4.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                items(filtered, key = { it.id }) { entry ->
                    val (pillBg, pillFg) = when (entry.status) {
                        DownloadStatus.COMPLETED -> semantic.successContainer to semantic.success
                        DownloadStatus.DOWNLOADING, DownloadStatus.QUEUED -> bloom.sel to bloom.selink
                        DownloadStatus.PAUSED -> semantic.warningBg to semantic.warningAccent
                        DownloadStatus.FAILED, DownloadStatus.CANCELLED -> bloom.mix(bloom.error, bloom.pane, 0.16f) to bloom.error
                    }
                    Surface(
                        shape = BloomShape(12.dp),
                        color = bloom.pane,
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, bloom.rule, BloomShape(12.dp)),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                BloomFileIcon(name = entry.fileName, isDir = false)
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(
                                        text = entry.fileName,
                                        fontSize = 13.5.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val meta = buildList {
                                        if (entry.totalBytes > 0L) {
                                            add("${DownloadFileHelper.formatBytes(entry.downloadedBytes)} / ${DownloadFileHelper.formatBytes(entry.totalBytes)}")
                                        } else if (entry.downloadedBytes > 0L) {
                                            add(DownloadFileHelper.formatBytes(entry.downloadedBytes))
                                        }
                                        if (entry.sourceLabel.isNotBlank()) add(entry.sourceLabel)
                                        add(SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(entry.createdAt)))
                                    }.joinToString(" · ")
                                    Text(
                                        text = meta,
                                        fontSize = 11.sp,
                                        color = bloom.dim,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                StatusPill(entry.status.label, pillBg, pillFg)
                            }

                            if (entry.isActive) {
                                val p = entry.progress
                                if (p != null) {
                                    LinearProgressIndicator(
                                        progress = { p },
                                        color = bloom.accent,
                                        trackColor = bloom.soft,
                                        modifier = Modifier.fillMaxWidth().height(4.dp).clip(CircleShape),
                                    )
                                } else {
                                    LinearProgressIndicator(
                                        color = bloom.accent,
                                        trackColor = bloom.soft,
                                        modifier = Modifier.fillMaxWidth().height(4.dp).clip(CircleShape),
                                    )
                                }
                            }

                            entry.error?.takeIf { it.isNotBlank() }?.let {
                                Text(it, fontSize = 11.5.sp, color = bloom.error, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }

                            if (downloadStore != null) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    when (entry.status) {
                                        DownloadStatus.DOWNLOADING -> {
                                            IconButton(onClick = { downloadStore.pause(entry.id) }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Pause, contentDescription = UiText.pause, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                            IconButton(onClick = { downloadStore.cancel(entry.id) }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Close, contentDescription = UiText.cancel, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                        DownloadStatus.QUEUED -> {
                                            IconButton(onClick = { downloadStore.cancel(entry.id) }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Close, contentDescription = UiText.cancel, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                        DownloadStatus.PAUSED -> {
                                            if (!entry.url.startsWith("local://")) {
                                                IconButton(onClick = { downloadStore.retry(entry.id) }, modifier = Modifier.size(34.dp)) {
                                                    Icon(Icons.Rounded.PlayArrow, contentDescription = UiText.resume, tint = bloom.accent, modifier = Modifier.size(18.dp))
                                                }
                                            }
                                            IconButton(onClick = { pendingDelete = entry }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Delete, contentDescription = UiText.delete, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                        DownloadStatus.FAILED, DownloadStatus.CANCELLED -> {
                                            if (!entry.url.startsWith("local://")) {
                                                IconButton(onClick = { downloadStore.retry(entry.id) }, modifier = Modifier.size(34.dp)) {
                                                    Icon(Icons.Rounded.Refresh, contentDescription = UiText.retry, tint = bloom.accent, modifier = Modifier.size(18.dp))
                                                }
                                            }
                                            IconButton(onClick = { pendingDelete = entry }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Delete, contentDescription = UiText.delete, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                        DownloadStatus.COMPLETED -> {
                                            IconButton(
                                                onClick = {
                                                    val intent = downloadStore.buildOpenIntent(entry)
                                                    if (intent != null) {
                                                        runCatching { context.startActivity(intent) }.onFailure {
                                                            Toast.makeText(context, UiText.no_app_can_open_this_file, Toast.LENGTH_SHORT).show()
                                                        }
                                                    } else {
                                                        Toast.makeText(context, UiText.file_missing_or_moved, Toast.LENGTH_SHORT).show()
                                                    }
                                                },
                                                modifier = Modifier.size(34.dp),
                                            ) {
                                                Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = UiText.label_open, tint = bloom.strong, modifier = Modifier.size(18.dp))
                                            }
                                            IconButton(
                                                onClick = {
                                                    val intent = downloadStore.buildShareIntent(entry)
                                                    if (intent != null) runCatching { context.startActivity(intent) }
                                                },
                                                modifier = Modifier.size(34.dp),
                                            ) {
                                                Icon(Icons.Rounded.Share, contentDescription = UiText.share, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                            IconButton(onClick = { pendingDelete = entry }, modifier = Modifier.size(34.dp)) {
                                                Icon(Icons.Rounded.Delete, contentDescription = UiText.delete, tint = bloom.dim, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmClear && downloadStore != null) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            containerColor = bloom.pane,
            title = { Text(UiText.clear_finished_downloads, color = bloom.ink) },
            text = { Text(UiText.saved_files_will_stay_on_your_device, color = bloom.dim) },
            confirmButton = {
                TextButton(onClick = {
                    downloadStore.clearFinished(deleteFiles = false)
                    confirmClear = false
                }) { Text(UiText.clear_history) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) { Text(UiText.cancel) }
            },
        )
    }

    pendingDelete?.let { target ->
        if (downloadStore != null) {
            AlertDialog(
                onDismissRequest = { pendingDelete = null },
                containerColor = bloom.pane,
                title = { Text(UiText.remove_download, color = bloom.ink) },
                text = { Text(UiText.also_delete_the_local_file(target.fileName), color = bloom.dim) },
                confirmButton = {
                    TextButton(onClick = {
                        downloadStore.delete(target.id, deleteFile = true)
                        pendingDelete = null
                    }) { Text(UiText.remove_entry_and_file, color = bloom.error) }
                },
                dismissButton = {
                    Row {
                        TextButton(onClick = {
                            downloadStore.delete(target.id, deleteFile = false)
                            pendingDelete = null
                        }) { Text(UiText.remove_entry_only) }
                        TextButton(onClick = { pendingDelete = null }) { Text(UiText.cancel) }
                    }
                },
            )
        }
    }
}

@Composable
private fun DrawerSubpanelHeader(
    title: String,
    subtitle: String,
    onRefresh: (() -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    Column(Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 10.dp, top = 4.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Text(
                text = title,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    fontSize = 11.5.sp,
                    color = bloom.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }
            trailing?.invoke()
            if (onRefresh != null) {
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onRefresh),
                    contentAlignment = Alignment.Center,
                ) {
                    BloomArtIcon("refresh", size = 15.dp, tint = bloom.dim)
                }
            }
        }
        HorizontalDivider(
            modifier = Modifier.padding(horizontal = 12.dp),
            thickness = 1.dp,
            color = bloom.rule.copy(alpha = 0.7f),
        )
    }
}

@Composable
private fun DrawerNoWorkspaceEmptyState(
    title: String,
    subtitle: String,
    onBindFolder: (() -> Unit)? = null,
    onGoToSessions: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BloomArtIcon("folder_open", size = 34.dp, tint = bloom.mute)
            Text(
                text = title,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = bloom.dim,
            )
            if (onBindFolder != null) {
                Surface(
                    onClick = onBindFolder,
                    shape = CircleShape,
                    color = bloom.accent,
                ) {
                    Text(
                        text = UiText.bind_folder,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.on,
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                    )
                }
            }
            Surface(
                onClick = onGoToSessions,
                shape = CircleShape,
                color = bloom.sel,
            ) {
                Text(
                    text = UiText.go_to_sessions,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.selink,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun DrawerInlineError(message: String, onRetry: () -> Unit) {
    val bloom = LocalBloomColors.current
    Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(message, style = MaterialTheme.typography.bodySmall, color = bloom.error)
            Surface(onClick = onRetry, shape = CircleShape, color = bloom.sel) {
                Text(
                    text = UiText.retry,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.selink,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                )
            }
        }
    }
}
