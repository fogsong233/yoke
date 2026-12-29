package fogsong.yoke.ui.screens.drawer

import fogsong.yoke.core.UiText
import fogsong.yoke.ui.components.bloomSheetScroll
import fogsong.yoke.ui.components.PendingRemoval
import fogsong.yoke.ui.components.RemovalConfirmation
import fogsong.yoke.data.model.drawerProjects
import fogsong.yoke.data.model.parentFolder
import fogsong.yoke.data.model.workerFolder
import fogsong.yoke.data.model.workspaceHosts
import androidx.compose.foundation.horizontalScroll
import fogsong.yoke.data.model.FolderStart
import fogsong.yoke.ui.components.BloomSelectPill
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.download.DownloadEntry
import fogsong.yoke.data.download.DownloadStore
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.GitChangedFile
import fogsong.yoke.data.model.ProjectInfo
import fogsong.yoke.data.model.RemoteSurfaceInfo
import fogsong.yoke.data.model.RunState
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.screens.permissions.PermissionEntryPoint
import fogsong.yoke.ui.components.BloomActivityGlyph
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomUsagePanel
import fogsong.yoke.ui.components.YokeLogo
import fogsong.yoke.ui.components.classifyActivityPhase
import fogsong.yoke.ui.screens.chat.components.BloomSheetDragHandle
import fogsong.yoke.ui.screens.chat.components.BloomStartEntryCard
import fogsong.yoke.ui.screens.chat.components.formatDate
import fogsong.yoke.ui.screens.chat.components.formatRelativeTime
import fogsong.yoke.ui.screens.surface.DeviceRoot
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.BloomUnrollEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.bloomPressScale
import fogsong.yoke.ui.theme.bloomSplicedShape
import kotlinx.coroutines.delay

/**
 * Workspaces and embedded rotary-wheel panels in the Android drawer:
 * - Left Yoke mark opens Settings (long-press opens quick Appearance)
 * - Right 5-icon cyclic wheel (`Sessions` / `Devices` / `Files` / `Changes` / `Downloads`)
 *   anchored at slot 0 with 1:1 synchronized horizontal swipe of all 5 live panels
 * - No close `×` button (tap right scrim or drag left to close)
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun WorkspaceDrawerSheet(
    state: CenterUiState,
    activeWorkspaceId: String?,
    downloads: List<DownloadEntry>,
    onSelectWorkspace: (String) -> Unit,
    onJumpToMessage: (String, String) -> Unit = { wsId, _ -> onSelectWorkspace(wsId) },
    onNewChat: (String?) -> Unit,
    onNewProject: () -> Unit,
    onNewFolder: (FolderStart) -> Unit,
    onSearchServer: (String) -> Unit = {},
    onOpenAppearance: () -> Unit = {},
    onCloseDrawer: () -> Unit = {},
    onOpenSurfaces: () -> Unit = {},
    onOpenSettings: () -> Unit,
    onOpenPermissions: () -> Unit = {},
    onOpenBoard: (String) -> Unit,
    onPurgeArchived: (String?) -> Unit,
    onRenameProject: (String, String) -> Unit = { _, _ -> },
    onBindProjectFolder: (String, String) -> Unit = { _, _ -> },
    onEditProjectFolder: (String, String, String, Boolean) -> Unit = { _, _, _, _ -> },
    onListDirs: (String, String) -> Unit = { _, _ -> },
    onArchiveProject: (String, Boolean) -> Unit = { _, _ -> },
    onDeleteProject: (String) -> Unit = {},
    onArchiveWorkspace: (String) -> Unit = {},
    onRestoreWorkspace: (String) -> Unit = {},
    onDeleteWorkspace: (String) -> Unit = {},
    onSetReporting: (String, Boolean) -> Unit = { _, _ -> },
    onSetDefaultAccount: (String?) -> Unit = {},
    rotaryController: RotaryDrawerController? = null,
    sessionCache: DrawerSessionCache? = null,
    centerClient: CenterClient? = null,
    downloadStore: DownloadStore? = null,
    activeStageFilePath: String? = null,
    activeStageDiffPath: String? = null,
    onOpenStageFile: (workspaceId: String, workspaceName: String, path: String) -> Unit = { _, _, _ -> },
    onOpenStageDiff: (workspaceId: String, file: GitChangedFile, against: String) -> Unit = { _, _, _ -> },
    onOpenStageScreen: (RemoteSurfaceInfo) -> Unit = { onOpenSurfaces() },
    onOpenStageDeviceRoot: (DeviceRoot) -> Unit = { onOpenSurfaces() },
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val controller = rotaryController ?: rememberRotaryDrawerController()

    var searchQuery by remember { mutableStateOf("") }
    LaunchedEffect(searchQuery, state.connected) {
        submitDrawerSearch(searchQuery, state.connected, onSearchServer)
    }

    val activeProjects = remember(state.projects, state.workspaces) { state.drawerProjects(false) }
    val shelvedProjects = remember(state.projects, state.workspaces) { state.drawerProjects(true) }
    val activeWorkspaces = remember(state.workspaces) { state.workspaces.filter { !it.isArchived } }
    val archivedWorkspaces = remember(state.workspaces) { state.workspaces.filter { it.isArchived } }

    val conversations = remember(activeWorkspaces) {
        activeWorkspaces.filter { it.projectLink == null && it.task }.sortedByDescending { it.sortTimestamp }
    }
    val folderGroups = remember(activeWorkspaces) {
        activeWorkspaces
            .filter { it.projectLink == null && !it.task }
            .groupBy { "${it.hostId}:${it.cwd}" }
            .values
            .map { list -> list.sortedByDescending { it.sortTimestamp } }
            .sortedByDescending { it.firstOrNull()?.sortTimestamp ?: 0L }
    }
    val standaloneArchived = remember(archivedWorkspaces) {
        archivedWorkspaces.filter { it.projectLink == null }.sortedByDescending { it.sortTimestamp }
    }

    // Preserved states across all 5 embedded drawer panels (hoisted via DrawerSessionCache so drawer close/open keeps scroll + expanded tree)
    val drawerCache = sessionCache ?: remember { DrawerSessionCache() }
    val sessionsListState = drawerCache.sessionsListState
    val devicesListState = drawerCache.devicesListState
    val filesListState = drawerCache.filesListState
    val changesListState = drawerCache.changesListState
    val downloadsListState = drawerCache.downloadsListState
    val filesTreeState = remember { DrawerFilesTreeState() }
    val changesTreeState = remember { DrawerChangesTreeState() }

    val expandedGroups = remember { mutableStateMapOf<String, Boolean>() }
    val expandedProjectArchives = remember { mutableStateMapOf<String, Boolean>() }
    var showConversations by remember { mutableStateOf(true) }
    var showShelved by remember { mutableStateOf(false) }
    var showArchived by remember { mutableStateOf(false) }
    var showStartMenu by remember { mutableStateOf(false) }

    var removal by remember { mutableStateOf<PendingRemoval?>(null) }
    removal?.let { RemovalConfirmation(it) { removal = null } }
    var workspaceMenuTarget by remember { mutableStateOf<WorkspaceInfo?>(null) }
    var projectMenuTarget by remember { mutableStateOf<ProjectInfo?>(null) }
    var projectMenuStartBind by remember { mutableStateOf(false) }

    val activeDownloads = remember(downloads) { downloads.count { it.isActive } }
    val activeWs = remember(state.workspaces, activeWorkspaceId) { state.workspaces.firstOrNull { it.id == activeWorkspaceId } }
    val activeBindableProject = remember(state.projects, activeWs) {
        val pid = activeWs?.projectLink?.projectId ?: return@remember null
        state.projects.firstOrNull { it.id == pid && it.taskProject && !it.isArchived }
    }
    val activeHostMetrics = remember(state.hosts, activeWs?.hostId) {
        state.hostById(activeWs?.hostId)?.metrics ?: state.hosts.firstOrNull { it.connected && it.metrics != null }?.metrics
    }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = bloom.bg,
        contentColor = bloom.ink,
        shape = BloomShape(topEnd = 28.dp, bottomEnd = 28.dp),
    ) {
        Column(modifier = Modifier.fillMaxHeight().systemBarsPadding()) {
            // 1. Balanced Rotary Top Bar: Yoke Logo on left (tap -> Settings, long-press -> Appearance) + compact right-aligned 5-Icon Cyclic Wheel
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val markInteraction = remember { MutableInteractionSource() }
                val markPressed by markInteraction.collectIsPressedAsState()
                val markRotate by animateFloatAsState(
                    targetValue = if (markPressed) 28f else 0f,
                    animationSpec = tween(240, easing = BloomEase),
                    label = "brand_rotation",
                )
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .combinedClickable(
                            interactionSource = markInteraction,
                            indication = null,
                            onClick = onOpenSettings,
                            onLongClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                onOpenAppearance()
                            },
                        )
                        .semantics { contentDescription = UiText.settings },
                    contentAlignment = Alignment.Center,
                ) {
                    YokeLogo(
                        modifier = Modifier.offset(y = (-1).dp).width(24.dp).height(20.dp).rotate(markRotate),
                        contentDescription = UiText.settings,
                    )
                    if (!state.connected) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(bottom = 4.dp, end = 4.dp)
                                .size(7.5.dp)
                                .clip(CircleShape)
                                .background(bloom.error),
                        )
                    }
                }

                RotaryModeWheelHeader(
                    controller = controller,
                    activeDownloads = activeDownloads,
                    modifier = Modifier.weight(1f).height(38.dp),
                )
            }

            PermissionEntryPoint(state, onOpenPermissions)

            // 2. 1:1 Synchronized Horizontal Swipe Body across the 5 embedded panels.
            // Keep active + both circular neighbors mounted with stable key(slotIndex) so rolling
            // in either direction runs at locked frame rate with zero mid-drag LazyColumn rebuilds.
            val swipe = RotaryDetentEngine.contentSwipe(controller.visualPos, DrawerMode.SLOT_COUNT)
            BoxWithConstraints(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .clipToBounds(),
            ) {
                val widthPx = with(LocalDensity.current) { maxWidth.toPx().coerceAtLeast(1f) }
                val activeIdx = controller.activeIndex
                val mountedSlots = remember(activeIdx, swipe.baseSlot, swipe.nextSlot) {
                    linkedSetOf(
                        floorMod(activeIdx - 1, DrawerMode.SLOT_COUNT),
                        activeIdx,
                        floorMod(activeIdx + 1, DrawerMode.SLOT_COUNT),
                        swipe.baseSlot,
                        swipe.nextSlot,
                    ).toList()
                }
                for (slotIndex in mountedSlots) {
                    key(slotIndex) {
                        val isBase = slotIndex == swipe.baseSlot
                        val isNext = slotIndex == swipe.nextSlot && swipe.progress > 0.001f && swipe.nextSlot != swipe.baseSlot
                        val isVisible = isBase || isNext
                        val tx = when {
                            isBase -> swipe.baseTranslationXFraction * widthPx
                            isNext -> swipe.nextTranslationXFraction * widthPx
                            else -> widthPx * 2f
                        }
                        val pageAlpha = when {
                            isBase -> swipe.baseAlpha
                            isNext -> swipe.nextAlpha
                            else -> 0f
                        }
                        val pageScale = when {
                            isBase -> swipe.baseScale
                            isNext -> swipe.nextScale
                            else -> 0.97f
                        }
                        val mode = DrawerMode.fromIndex(slotIndex)
                        val isActivePanel = controller.activeMode == mode
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer {
                                    translationX = tx
                                    alpha = if (isVisible) pageAlpha else 0f
                                    scaleX = pageScale
                                    scaleY = pageScale
                                },
                        ) {
                            when (mode) {
                                DrawerMode.SESSIONS -> {
                                    DrawerSessionsBody(
                                        state = state,
                                        activeWorkspaceId = activeWorkspaceId,
                                        searchQuery = searchQuery,
                                        onSearchQueryChange = { searchQuery = it },
                                        showStartMenu = showStartMenu,
                                        onToggleStartMenu = { showStartMenu = !showStartMenu },
                                        conversations = conversations,
                                        activeProjects = activeProjects,
                                        shelvedProjects = shelvedProjects,
                                        folderGroups = folderGroups,
                                        standaloneArchived = standaloneArchived,
                                        activeWorkspaces = activeWorkspaces,
                                        archivedWorkspaces = archivedWorkspaces,
                                        expandedGroups = expandedGroups,
                                        expandedProjectArchives = expandedProjectArchives,
                                        showConversations = showConversations,
                                        onToggleConversations = { showConversations = !showConversations },
                                        showShelved = showShelved,
                                        onToggleShelved = { showShelved = !showShelved },
                                        showArchived = showArchived,
                                        onToggleArchived = { showArchived = !showArchived },
                                        listState = sessionsListState,
                                        onSelectWorkspace = onSelectWorkspace,
                                        onJumpToMessage = onJumpToMessage,
                                        onNewChat = onNewChat,
                                        onNewFolder = onNewFolder,
                                        onNewProject = onNewProject,
                                        onRequestRemoval = { removal = it },
                                        onPurgeArchived = onPurgeArchived,
                                        onLongClickWorkspace = { ws ->
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            workspaceMenuTarget = ws
                                        },
                                        onLongClickProject = { proj ->
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            projectMenuStartBind = false
                                            projectMenuTarget = proj
                                        },
                                    )
                                }
                                DrawerMode.DEVICES -> {
                                    DrawerDevicesPanel(
                                        state = state,
                                        listState = devicesListState,
                                        client = centerClient,
                                        isActive = isActivePanel,
                                        onOpenScreen = onOpenStageScreen,
                                        onOpenDeviceRoot = onOpenStageDeviceRoot,
                                    )
                                }
                                DrawerMode.FILES -> {
                                    val expandedMap = drawerCache.expandedDirsFor(
                                        activeWs?.let { "${it.id}:${it.cwd}" } ?: "__none__",
                                    )
                                    DrawerFilesPanel(
                                        workspace = activeWs,
                                        connected = state.connected,
                                        client = centerClient,
                                        treeState = filesTreeState,
                                        expandedDirs = expandedMap,
                                        listState = filesListState,
                                        isActive = isActivePanel,
                                        activeFilePath = activeStageFilePath,
                                        bindableProject = activeBindableProject,
                                        onBindFolder = { proj ->
                                            projectMenuStartBind = true
                                            projectMenuTarget = proj
                                        },
                                        onOpenFile = onOpenStageFile,
                                        onGoToSessions = { controller.selectMode(DrawerMode.SESSIONS) },
                                    )
                                }
                                DrawerMode.CHANGES -> {
                                    val closedMap = drawerCache.closedChangesFor(
                                        activeWs?.let { "${it.id}:${it.cwd}" } ?: "__none__",
                                    )
                                    DrawerChangesPanel(
                                        workspace = activeWs,
                                        connected = state.connected,
                                        client = centerClient,
                                        changesState = changesTreeState,
                                        closedFolders = closedMap,
                                        listState = changesListState,
                                        isActive = isActivePanel,
                                        activeDiffPath = activeStageDiffPath,
                                        bindableProject = activeBindableProject,
                                        onBindFolder = { proj ->
                                            projectMenuStartBind = true
                                            projectMenuTarget = proj
                                        },
                                        onOpenDiff = onOpenStageDiff,
                                        onGoToSessions = { controller.selectMode(DrawerMode.SESSIONS) },
                                    )
                                }
                                DrawerMode.DOWNLOADS -> {
                                    DrawerDownloadsPanel(
                                        downloads = downloads,
                                        downloadStore = downloadStore,
                                        listState = downloadsListState,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 3. Persistent Unrolling Ring-to-Bar CPU / Mem / Quota `BloomUsagePanel`
            BloomUsagePanel(
                hostQuota = state.hostById(activeWs?.hostId)?.quota.orEmpty(),
                status = state.systemStatus,
                activeMetrics = activeHostMetrics,
                accounts = state.accounts,
                defaultAccount = state.defaultAccount,
                onSetDefaultAccount = onSetDefaultAccount,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
    }

    // Long-press Workspace ActionSheet (`DrawerGroup.tsx#WorkspaceRow`)
    workspaceMenuTarget?.let { ws ->
        DrawerWorkspaceActionSheet(
            ws = ws,
            deviceLabel = state.hostById(ws.hostId)?.label ?: ws.hostId,
            onToggleReporting = { reports -> onSetReporting(ws.id, reports) },
            onArchive = { onArchiveWorkspace(ws.id) },
            onRestore = { onRestoreWorkspace(ws.id) },
            onDelete = { onDeleteWorkspace(ws.id) },
            onDismiss = { workspaceMenuTarget = null },
        )
    }

    // Long-press Project ActionSheet (`DrawerGroup.tsx#DrawerGroup`)
    projectMenuTarget?.let { state.projectById(it.id) }?.let { proj ->
        DrawerProjectActionSheet(
            project = proj,
            state = state,
            deviceLabel = proj.hostId?.let { id -> state.hostById(id)?.label ?: id },
            initialBind = projectMenuStartBind,
            onListDirs = onListDirs,
            onOpenBoard = { onOpenBoard(proj.id) },
            onBindFolder = { path -> onBindProjectFolder(proj.id, path) },
            onEditFolder = { host, path, add -> onEditProjectFolder(proj.id, host, path, add) },
            onStart = { host, path -> onNewFolder(FolderStart(path, host, proj.id, proj.name)) },
            onRename = { newName -> onRenameProject(proj.id, newName) },
            onArchive = { onArchiveProject(proj.id, true) },
            onRestore = { onArchiveProject(proj.id, false) },
            onDelete = { onDeleteProject(proj.id) },
            onDismiss = {
                projectMenuStartBind = false
                projectMenuTarget = null
            },
        )
    }
}

private fun drawerModeLabel(mode: DrawerMode): String = when (mode) {
    DrawerMode.SESSIONS -> UiText.sessions
    DrawerMode.DEVICES -> UiText.devices
    DrawerMode.FILES -> UiText.files
    DrawerMode.CHANGES -> UiText.changes
    DrawerMode.DOWNLOADS -> UiText.downloads
}

/**
 * 5-icon cyclic rotary header wheel:
 * - Slot 0 (leftmost) always anchors the currently active panel with rounded highlight pill + impact bounce.
 * - Slots 1..4 decay smoothly in alpha and scale to the right.
 * - Tapping any icon rotates along the shortest cyclic path (max 2 steps) with the same spring + haptic tick.
 */
@Composable
internal fun RotaryModeWheelHeader(
    controller: RotaryDrawerController,
    activeDownloads: Int,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val density = LocalDensity.current
    val slots = RotaryDetentEngine.slotLayout(controller.visualPos, DrawerMode.SLOT_COUNT)
    val impact = controller.impactScale

    BoxWithConstraints(
        modifier = modifier,
        contentAlignment = Alignment.CenterEnd,
    ) {
        val availWidthPx = with(density) { maxWidth.toPx().coerceAtLeast(154f) }
        val slotWidthDp = 34.dp
        val slotWidthPx = with(density) { slotWidthDp.toPx() }
        val preferredStepPx = with(density) { 36.dp.toPx() }
        val minStepPx = with(density) { 30.dp.toPx() }
        val stepPx = minOf(
            preferredStepPx,
            ((availWidthPx - slotWidthPx) / (DrawerMode.SLOT_COUNT - 1).toFloat()).coerceAtLeast(minStepPx),
        )
        val wheelWidthDp = with(density) { (slotWidthPx + stepPx * (DrawerMode.SLOT_COUNT - 1)).toDp() }

        Box(
            modifier = Modifier
                .width(wheelWidthDp)
                .height(36.dp)
                .clipToBounds(),
            contentAlignment = Alignment.CenterStart,
        ) {
            for (visual in slots) {
                val mode = DrawerMode.fromIndex(visual.slotIndex)
                val isDownload = mode == DrawerMode.DOWNLOADS
                val combinedScale = visual.scale * (1f + (impact - 1f) * visual.pillAlpha)
                val tint = lerp(bloom.dim, bloom.selink, visual.pillAlpha)
                val pillColor = bloom.sel.copy(alpha = visual.pillAlpha)
                val pillBorder = bloom.accent.copy(alpha = 0.24f * visual.pillAlpha)
                val label = drawerModeLabel(mode)
                val pillShape = BloomShape(11.dp)

                Box(
                    modifier = Modifier
                        .size(width = slotWidthDp, height = 34.dp)
                        .graphicsLayer {
                            translationX = visual.position * stepPx
                            scaleX = combinedScale
                            scaleY = combinedScale
                            alpha = visual.alpha
                        }
                        .clip(pillShape)
                        .background(pillColor)
                        .then(
                            if (visual.pillAlpha > 0.02f) {
                                Modifier.border(1.dp, pillBorder, pillShape)
                            } else {
                                Modifier
                            },
                        )
                        .clickable(
                            interactionSource = remember(mode) { MutableInteractionSource() },
                            indication = null,
                        ) { controller.selectMode(mode) }
                        .semantics { contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) {
                    BloomArtIcon(
                        name = mode.iconName,
                        size = 19.dp,
                        tint = tint,
                    )
                    if (isDownload && activeDownloads > 0) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(top = 5.dp, end = 5.dp)
                                .size(6.5.dp)
                                .clip(CircleShape)
                                .background(bloom.accent),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DrawerSessionsBody(
    state: CenterUiState,
    activeWorkspaceId: String?,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    showStartMenu: Boolean,
    onToggleStartMenu: () -> Unit,
    conversations: List<WorkspaceInfo>,
    activeProjects: List<ProjectInfo>,
    shelvedProjects: List<ProjectInfo>,
    folderGroups: List<List<WorkspaceInfo>>,
    standaloneArchived: List<WorkspaceInfo>,
    activeWorkspaces: List<WorkspaceInfo>,
    archivedWorkspaces: List<WorkspaceInfo>,
    expandedGroups: MutableMap<String, Boolean>,
    expandedProjectArchives: MutableMap<String, Boolean>,
    showConversations: Boolean,
    onToggleConversations: () -> Unit,
    showShelved: Boolean,
    onToggleShelved: () -> Unit,
    showArchived: Boolean,
    onToggleArchived: () -> Unit,
    listState: LazyListState,
    onSelectWorkspace: (String) -> Unit,
    onJumpToMessage: (String, String) -> Unit,
    onNewChat: (String?) -> Unit,
    onNewFolder: (FolderStart) -> Unit,
    onNewProject: () -> Unit,
    onRequestRemoval: (PendingRemoval) -> Unit,
    onPurgeArchived: (String?) -> Unit,
    onLongClickWorkspace: (WorkspaceInfo) -> Unit,
    onLongClickProject: (ProjectInfo) -> Unit,
) {
    val bloom = LocalBloomColors.current
    Column(Modifier.fillMaxSize()) {
        // Inline Search bar (`BasicTextField`) + `46dp` `17dp`-radius `--accent` `+` Start button
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                shape = BloomShape(22.dp),
                color = bloom.pane,
                modifier = Modifier.weight(1f).height(46.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxSize().padding(start = 14.dp, end = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BloomArtIcon("search", size = 19.dp, tint = bloom.dim)
                    Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (searchQuery.isEmpty()) {
                            Text(UiText.search_messages, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                        }
                        BasicTextField(
                            value = searchQuery,
                            onValueChange = onSearchQueryChange,
                            singleLine = true,
                            textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                            cursorBrush = SolidColor(bloom.accent),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (searchQuery.isNotEmpty()) {
                        IconButton(onClick = { onSearchQueryChange("") }, modifier = Modifier.size(32.dp)) {
                            BloomArtIcon("close", size = 16.dp, tint = bloom.dim)
                        }
                    }
                }
            }

            val createInteraction = remember { MutableInteractionSource() }
            val plusRotate by animateFloatAsState(
                targetValue = if (showStartMenu) 45f else 0f,
                animationSpec = tween(260, easing = BloomEase),
                label = "create_rot",
            )
            Surface(
                onClick = onToggleStartMenu,
                interactionSource = createInteraction,
                shape = BloomShape(17.dp),
                color = bloom.accent,
                contentColor = bloom.on,
                modifier = Modifier.size(46.dp).bloomPressScale(createInteraction, 0.90f),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    BloomArtIcon("add", size = 23.dp, tint = bloom.on, modifier = Modifier.rotate(plusRotate))
                }
            }
        }

        AnimatedVisibility(
            visible = showStartMenu,
            enter = expandVertically(tween(260, easing = BloomUnrollEase), expandFrom = Alignment.Top) + fadeIn(tween(180)),
            exit = shrinkVertically(tween(180, easing = BloomUnrollEase), shrinkTowards = Alignment.Top) + fadeOut(tween(120)),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                BloomStartEntryCard(
                    shape = BloomShape(topStart = 22.dp, topEnd = 22.dp, bottomStart = 6.dp, bottomEnd = 6.dp),
                    iconName = "conversation",
                    title = UiText.new_conversation,
                    subtitle = UiText.chat_without_a_folder,
                    onClick = { onToggleStartMenu(); onNewChat(null) },
                )
                BloomStartEntryCard(
                    shape = BloomShape(6.dp),
                    iconName = "folder_open",
                    title = UiText.new_workspace,
                    subtitle = UiText.work_in_a_folder_on_a_device,
                    onClick = { onToggleStartMenu(); onNewFolder(FolderStart()) },
                )
                BloomStartEntryCard(
                    shape = BloomShape(topStart = 6.dp, topEnd = 6.dp, bottomStart = 22.dp, bottomEnd = 22.dp),
                    iconName = "project",
                    title = UiText.new_project,
                    subtitle = UiText.share_a_board_and_notes_across_sessions,
                    onClick = { onToggleStartMenu(); onNewProject() },
                )
            }
        }

        if (searchQuery.trim().isNotEmpty()) {
            val hits = state.searchResults.takeIf { state.searchQuery == searchQuery.trim() }.orEmpty()
            LazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                if (hits.isEmpty()) {
                    item {
                        Text(
                            text = when {
                                !state.connected -> UiText.disconnected
                                state.searchQuery != searchQuery.trim() || state.searchLoading -> UiText.searching
                                else -> state.searchError ?: UiText.no_results
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = bloom.dim,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                } else {
                    itemsIndexed(hits, key = { _, it -> "${it.workspaceId}_${it.messageId}" }) { idx, hit ->
                        Surface(
                            onClick = {
                                onSearchQueryChange("")
                                onJumpToMessage(hit.workspaceId, hit.messageId)
                            },
                            shape = bloomSplicedShape(idx, hits.size, outer = 22.dp, inner = 5.dp),
                            color = bloom.pane,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = hit.workspaceName,
                                        style = MaterialTheme.typography.labelLarge,
                                        fontWeight = FontWeight.SemiBold,
                                        color = bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (hit.timestamp > 0L) {
                                        Text(formatDate(hit.timestamp), fontSize = 10.5.sp, color = bloom.mute)
                                    }
                                }
                                Text(
                                    text = hit.snippet,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = bloom.dim,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(start = 12.dp, end = 20.dp, top = 8.dp, bottom = 6.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                if (conversations.isNotEmpty()) {
                    item(key = "hdr_conv") {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 4.dp, top = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(CircleShape)
                                    .clickable { onToggleConversations() }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(UiText.temporary_chats, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = bloom.accent)
                                BloomArtIcon(
                                    "expand_more",
                                    size = 16.dp,
                                    tint = bloom.accent,
                                    modifier = Modifier.rotate(if (showConversations) 0f else -90f),
                                )
                                if (!showConversations) {
                                    Text("${conversations.size}", fontSize = 11.sp, color = bloom.dim)
                                }
                            }
                            IconButton(onClick = { onNewChat(null) }, modifier = Modifier.size(30.dp)) {
                                BloomArtIcon("add", size = 18.dp, tint = bloom.dim)
                            }
                        }
                    }
                    if (showConversations) {
                        items(conversations, key = { "conv_${it.id}" }) { ws ->
                            val host = state.hostById(ws.hostId)
                            val subtitle = (host?.label ?: ws.hostId) + if (!state.connected || host?.connected == false) UiText.offline_label else ""
                            BloomConversationPill(
                                ws = ws,
                                subtitle = subtitle,
                                selected = ws.id == activeWorkspaceId,
                                onClick = { onSelectWorkspace(ws.id) },
                                onLongClick = { onLongClickWorkspace(ws) },
                            )
                        }
                    }
                }

                if (activeProjects.isNotEmpty()) {
                    item(key = "hdr_proj") {
                        if (conversations.isNotEmpty()) HorizontalDivider(color = bloom.rule)
                        Text(
                            text = UiText.projects,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.accent,
                            modifier = Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp),
                        )
                    }
                    itemsIndexed(activeProjects, key = { _, project -> "proj_${project.id}" }) { index, project ->
                        if (index > 0) Spacer(Modifier.height(9.dp))
                        val liveMembers = activeWorkspaces
                            .filter { it.projectLink?.projectId == project.id }
                            .sortedWith(
                                compareByDescending<WorkspaceInfo> { it.projectLink?.role == "lead" }
                                    .thenByDescending { it.sortTimestamp },
                            )
                        val pastMembers = archivedWorkspaces
                            .filter { it.projectLink?.projectId == project.id && it.projectLink.role != "lead" }
                            .sortedByDescending { it.sortTimestamp }
                        val expanded = expandedGroups["p:${project.id}"]
                            ?: (liveMembers.any { it.id == activeWorkspaceId } || pastMembers.any { it.id == activeWorkspaceId } || activeProjects.size <= 3)
                        val archExpanded = expandedProjectArchives[project.id]
                            ?: pastMembers.any { it.id == activeWorkspaceId }
                        BloomDrawerGroupCard(
                            title = project.name,
                            iconName = "view_kanban",
                            branch = liveMembers.firstOrNull()?.git?.branch,
                            members = liveMembers,
                            archivedMembers = pastMembers,
                            activeWorkspaceId = activeWorkspaceId,
                            expanded = expanded,
                            archivedExpanded = archExpanded,
                            onToggle = { expandedGroups["p:${project.id}"] = !expanded },
                            onToggleArchived = { expandedProjectArchives[project.id] = !archExpanded },
                            onPurgeArchived = { onRequestRemoval(PendingRemoval.archive(project.id, project.name, onPurgeArchived)) },
                            onLongClickHeader = { onLongClickProject(project) },
                            onSelectWorkspace = onSelectWorkspace,
                            onLongClickWorkspace = onLongClickWorkspace,
                            onNewTask = {
                                val folder = project.workerFolder(state.workspaces)
                                if (folder != null) onNewFolder(folder) else onNewChat(project.id)
                            },
                        )
                    }
                }

                if (folderGroups.isNotEmpty()) {
                    item(key = "hdr_folders") {
                        Text(
                            text = UiText.folders,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.accent,
                            modifier = Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp),
                        )
                    }
                    items(folderGroups, key = { "fld_${it.first().hostId}:${it.first().cwd}" }) { list ->
                        val first = list.first()
                        val key = "f:${first.hostId}:${first.cwd}"
                        val label = first.cwd.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifBlank { first.cwd }
                        val expanded = expandedGroups[key] ?: list.any { it.id == activeWorkspaceId }
                        BloomDrawerGroupCard(
                            title = label,
                            iconName = "folder_open",
                            branch = first.git?.branch,
                            members = list,
                            archivedMembers = emptyList(),
                            activeWorkspaceId = activeWorkspaceId,
                            expanded = expanded,
                            archivedExpanded = false,
                            onToggle = { expandedGroups[key] = !expanded },
                            onToggleArchived = {},
                            onPurgeArchived = {},
                            onLongClickHeader = {},
                            onSelectWorkspace = onSelectWorkspace,
                            onLongClickWorkspace = onLongClickWorkspace,
                            onNewTask = { onNewFolder(FolderStart(first.cwd, first.hostId)) },
                        )
                    }
                }

                if (conversations.isEmpty() && activeProjects.isEmpty() && folderGroups.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text = if (state.initialized) UiText.no_workspaces_yet else UiText.syncing_workspaces,
                            style = MaterialTheme.typography.bodyMedium,
                            color = bloom.dim,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 24.dp),
                        )
                    }
                }

                if (shelvedProjects.isNotEmpty()) {
                    item(key = "shelved_hdr") {
                        DrawerFoldRow(
                            label = UiText.archived_projects,
                            count = shelvedProjects.size,
                            expanded = showShelved,
                            onToggle = onToggleShelved,
                        )
                    }
                    if (showShelved) {
                        itemsIndexed(shelvedProjects, key = { _, project -> "sh_${project.id}" }) { index, proj ->
                            if (index > 0) Spacer(Modifier.height(9.dp))
                            val members = state.workspaces.filter { it.projectLink?.projectId == proj.id }
                            val expanded = expandedGroups["sh:${proj.id}"] ?: false
                            BloomDrawerGroupCard(
                                title = proj.name,
                                iconName = "view_kanban",
                                branch = null,
                                members = members,
                                archivedMembers = emptyList(),
                                activeWorkspaceId = activeWorkspaceId,
                                expanded = expanded,
                                archivedExpanded = false,
                                onToggle = { expandedGroups["sh:${proj.id}"] = !expanded },
                                onToggleArchived = {},
                                onPurgeArchived = {},
                                onLongClickHeader = { onLongClickProject(proj) },
                                onSelectWorkspace = onSelectWorkspace,
                                onLongClickWorkspace = onLongClickWorkspace,
                                onNewTask = null,
                            )
                        }
                    }
                }

                if (standaloneArchived.isNotEmpty()) {
                    item(key = "arch_hdr") {
                        DrawerFoldRow(
                            label = UiText.archived,
                            count = standaloneArchived.size,
                            expanded = showArchived,
                            onToggle = onToggleArchived,
                            onClear = if (showArchived) {
                                { onRequestRemoval(PendingRemoval.archive(null, null, onPurgeArchived)) }
                            } else null,
                        )
                    }
                    if (showArchived) {
                        items(standaloneArchived, key = { "arch_${it.id}" }) { ws ->
                            BloomConversationPill(
                                ws = ws,
                                subtitle = ws.project,
                                selected = ws.id == activeWorkspaceId,
                                dimmed = true,
                                onClick = { onSelectWorkspace(ws.id) },
                                onLongClick = { onLongClickWorkspace(ws) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DrawerNoticeBadge(unread: Int, awaits: Boolean, onSelected: Boolean) {
    val bloom = LocalBloomColors.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (unread > 0) {
            Surface(shape = CircleShape, color = bloom.accent) {
                Text(
                    text = if (unread > 99) "99+" else "$unread",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    color = bloom.on,
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.5.dp),
                )
            }
        }
        if (awaits) {
            Box(Modifier.size(24.dp).clip(CircleShape).background(bloom.warning.copy(alpha = .08f)),
                contentAlignment = Alignment.Center) {
                BloomArtIcon("drawer_reply", size = 20.dp, tint = if (onSelected) bloom.selink else bloom.warning)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BloomConversationPill(
    ws: WorkspaceInfo,
    subtitle: String?,
    selected: Boolean,
    dimmed: Boolean = false,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val interaction = remember { MutableInteractionSource() }
    val activeAgent = remember(ws.agents) {
        ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
    }
    val shape = BloomShape(22.dp)
    Surface(
        shape = shape,
        color = if (selected) bloom.sel else Color.Transparent,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .bloomPressScale(interaction, 0.97f)
            .clip(shape)
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onClick = onClick,
                onLongClick = onLongClick,
            ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (ws.view != null) BloomArtIcon("view_quilt", size = 17.dp, tint = bloom.strong)
            else DrawerStatusDot(ws.isBusy, selected)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = ws.name,
                    fontSize = 15.sp, lineHeight = 18.sp,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    color = when {
                        selected -> bloom.selink
                        dimmed -> bloom.dim
                        else -> bloom.ink
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        fontSize = 12.5.sp, lineHeight = 16.sp,
                        color = if (selected) bloom.selink.copy(alpha = 0.72f) else bloom.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (activeAgent != null) {
                BloomActivityGlyph(
                    phase = classifyActivityPhase(activeAgent),
                    size = 19.dp,
                    tint = if (selected) bloom.selink else bloom.accent,
                )
            } else {
                val showNotice = ws.unread > 0 || (ws.awaitsUser && !selected)
                if (showNotice) {
                    DrawerNoticeBadge(ws.unread, ws.awaitsUser && !selected, selected)
                } else {
                    val rel = drawerTime(ws.sortTimestamp)
                    if (rel.isNotEmpty()) {
                        Text(rel, fontSize = 12.5.sp, lineHeight = 16.sp, color = if (selected) bloom.selink.copy(alpha = 0.65f) else bloom.mute)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun BloomDrawerGroupCard(
    title: String,
    iconName: String,
    branch: String?,
    members: List<WorkspaceInfo>,
    archivedMembers: List<WorkspaceInfo>,
    activeWorkspaceId: String?,
    expanded: Boolean,
    archivedExpanded: Boolean,
    onToggle: () -> Unit,
    onToggleArchived: () -> Unit,
    onPurgeArchived: () -> Unit,
    onLongClickHeader: () -> Unit,
    onSelectWorkspace: (String) -> Unit,
    onLongClickWorkspace: (WorkspaceInfo) -> Unit,
    onNewTask: (() -> Unit)?,
) {
    val bloom = LocalBloomColors.current
    val hasContent = members.isNotEmpty() || archivedMembers.isNotEmpty()
    val outerRadius by animateDpAsState(
        targetValue = if (expanded && hasContent) 28.dp else 22.dp,
        animationSpec = tween(260, easing = BloomUnrollEase),
        label = "proj_outer_r",
    )
    val busyAgent = remember(members) {
        members.firstNotNullOfOrNull { ws ->
            ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
        }
    }
    val workerCount = remember(members) { members.count { it.projectLink?.role != "lead" } }
    val containerColor = bloom.mix(bloom.accent, bloom.bg, if (expanded) 0.12f else 0.06f)

    Surface(
        shape = BloomShape(outerRadius),
        color = containerColor,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .combinedClickable(
                        onClick = onToggle,
                        onLongClick = onLongClickHeader,
                    )
                    .padding(start = 15.dp, end = 9.dp, top = 7.dp, bottom = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                // Exact `DrawerGroup` mark (`view_kanban` for projects, `folder_open` for folders!)
                BloomArtIcon(iconName, size = 19.dp, tint = bloom.strong)
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = if (expanded) bloom.strong else bloom.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (!expanded && workerCount > 0) {
                            Text("$workerCount", fontSize = 12.5.sp, lineHeight = 16.sp, color = bloom.dim)
                        }
                    }
                    if (!branch.isNullOrBlank()) {
                        Text(branch, fontSize = 12.5.sp, lineHeight = 16.sp, color = bloom.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (busyAgent != null && !expanded) {
                    BloomActivityGlyph(phase = classifyActivityPhase(busyAgent), size = 18.dp, tint = bloom.accent)
                }
                if (onNewTask != null) IconButton(onClick = onNewTask, modifier = Modifier.size(32.dp)) {
                    BloomArtIcon("add", size = 19.dp, tint = bloom.accent)
                }
            }

            AnimatedVisibility(
                visible = expanded && hasContent,
                enter = expandVertically(tween(260, easing = BloomUnrollEase), expandFrom = Alignment.Top) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(180, easing = BloomUnrollEase), shrinkTowards = Alignment.Top) + fadeOut(tween(120)),
            ) {
                Column(
                    modifier = Modifier.padding(start = 5.dp, end = 5.dp, bottom = 5.dp, top = 3.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    val totalVisible = members.size + if (archivedMembers.isNotEmpty()) 1 else 0
                    members.forEachIndexed { idx, ws ->
                        val selected = ws.id == activeWorkspaceId
                        val isLead = ws.projectLink?.role == "lead"
                        val rowShape = when {
                            totalVisible == 1 -> BloomShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 29.dp, bottomEnd = 29.dp)
                            idx == 0 -> BloomShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 4.dp, bottomEnd = 4.dp)
                            idx == members.lastIndex && archivedMembers.isEmpty() -> BloomShape(topStart = 4.dp, topEnd = 4.dp, bottomStart = 29.dp, bottomEnd = 29.dp)
                            else -> BloomShape(4.dp)
                        }
                        val activeAgent = ws.agents.firstOrNull { it.state == RunState.WORKING || it.state == RunState.WAITING }
                        val rowInteraction = remember { MutableInteractionSource() }
                        Surface(
                            shape = rowShape,
                            color = if (selected) bloom.sel else bloom.mix(bloom.accent, bloom.pane, 0.04f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .bloomPressScale(rowInteraction, 0.97f)
                                .clip(rowShape)
                                .combinedClickable(
                                    interactionSource = rowInteraction,
                                    indication = null,
                                    onClick = { onSelectWorkspace(ws.id) },
                                    onLongClick = { onLongClickWorkspace(ws) },
                                ),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (ws.view != null) BloomArtIcon("view_quilt", size = 17.dp, tint = bloom.strong)
                                else DrawerStatusDot(ws.isBusy, selected)
                                Text(
                                    text = ws.name,
                                    fontSize = 15.sp, lineHeight = 18.sp,
                                    fontWeight = if (selected || isLead) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) bloom.selink else bloom.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (activeAgent != null) {
                                    BloomActivityGlyph(
                                        phase = classifyActivityPhase(activeAgent),
                                        size = 18.dp,
                                        tint = if (selected) bloom.selink else bloom.accent,
                                    )
                                } else {
                                    val showNotice = ws.unread > 0 || (ws.awaitsUser && !selected)
                                    if (showNotice) {
                                        DrawerNoticeBadge(ws.unread, ws.awaitsUser && !selected, selected)
                                    }
                                    if (ws.unread == 0) {
                                        val rel = drawerTime(ws.sortTimestamp)
                                        if (rel.isNotEmpty()) {
                                            Text(rel, fontSize = 12.5.sp, color = if (selected) bloom.selink.copy(alpha = 0.65f) else bloom.mute)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Per-project folded Archived sessions (`Sidebar.tsx#archiveList`)
                    if (archivedMembers.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            DrawerFoldRow(
                                label = UiText.archived,
                                count = archivedMembers.size,
                                expanded = archivedExpanded,
                                onToggle = onToggleArchived,
                                onClear = if (archivedExpanded) onPurgeArchived else null,
                            )
                            if (archivedExpanded) {
                                archivedMembers.forEachIndexed { aIdx, ws ->
                                    val selected = ws.id == activeWorkspaceId
                                    val shape = if (aIdx == archivedMembers.lastIndex) {
                                        BloomShape(topStart = 4.dp, topEnd = 4.dp, bottomStart = 29.dp, bottomEnd = 29.dp)
                                    } else BloomShape(4.dp)
                                    Surface(
                                        shape = shape,
                                        color = if (selected) bloom.sel else bloom.mix(bloom.accent, bloom.pane, 0.02f),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(shape)
                                            .combinedClickable(
                                                onClick = { onSelectWorkspace(ws.id) },
                                                onLongClick = { onLongClickWorkspace(ws) },
                                            ),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                ws.name,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = if (selected) bloom.selink else bloom.dim,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            Text(formatRelativeTime(ws.sortTimestamp), fontSize = 10.sp, color = bloom.mute)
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

@Composable
private fun DrawerFoldRow(
    label: String,
    count: Int,
    expanded: Boolean,
    onToggle: () -> Unit,
    onClear: (() -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val arrowRot by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = tween(220, easing = BloomEase),
        label = "fold_rot",
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(BloomShape(16.dp))
            .clickable(onClick = onToggle)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        BloomArtIcon("drawer_arrow", size = 14.dp, tint = bloom.dim, modifier = Modifier.rotate(arrowRot))
        Text(label, style = MaterialTheme.typography.labelMedium, color = bloom.dim, modifier = Modifier.weight(1f))
        Text("$count", fontSize = 11.sp, color = bloom.mute)
        if (onClear != null) {
            Surface(onClick = onClear, shape = CircleShape, color = bloom.mix(bloom.error, bloom.bg, 0.14f)) {
                Text(
                    UiText.clear,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.error,
                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DrawerWorkspaceActionSheet(
    ws: WorkspaceInfo,
    deviceLabel: String,
    onToggleReporting: (Boolean) -> Unit,
    onArchive: () -> Unit,
    onRestore: () -> Unit,
    onDelete: () -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var confirmingDelete by remember { mutableStateOf(false) }
    val link = ws.projectLink
    val isLead = link?.role == "lead"

    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().bloomSheetScroll().padding(horizontal = 16.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(ws.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Text(
                text = listOfNotNull(deviceLabel.takeIf { it.isNotBlank() }, ws.cwd.takeIf { it.isNotBlank() }).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = bloom.dim,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            if (link?.role == "worker") {
                Surface(shape = BloomShape(20.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(UiText.report_to_project_lead, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = bloom.ink)
                            Text(UiText.when_off_this_session_runs_independently_and, style = MaterialTheme.typography.labelSmall, color = bloom.dim)
                        }
                        Switch(checked = !link.unreported, onCheckedChange = onToggleReporting)
                    }
                }
            }

            if (confirmingDelete) {
                Surface(shape = BloomShape(22.dp), color = bloom.mix(bloom.error, bloom.pane, 0.14f), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(UiText.permanently_delete_and_its_history(ws.name), style = MaterialTheme.typography.bodyMedium, color = bloom.error, fontWeight = FontWeight.SemiBold)
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Surface(onClick = { confirmingDelete = false }, shape = CircleShape, color = bloom.pane, modifier = Modifier.weight(1f).height(42.dp)) {
                                Box(contentAlignment = Alignment.Center) { Text(UiText.cancel, color = bloom.dim) }
                            }
                            Button(
                                onClick = { onDelete(); onDismiss() },
                                shape = CircleShape,
                                colors = ButtonDefaults.buttonColors(containerColor = bloom.error, contentColor = Color.White),
                                modifier = Modifier.weight(1f).height(42.dp),
                            ) { Text(UiText.delete) }
                        }
                    }
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    val actions = buildList<Triple<String, String, () -> Unit>> {
                        if (!isLead) {
                            if (ws.isArchived) add(Triple("unarchive", UiText.restore_session, { onRestore(); onDismiss() }))
                            else if (!ws.isBusy) add(Triple("archive", UiText.archive_session, { onArchive(); onDismiss() }))
                            add(Triple("delete", UiText.delete_session, { confirmingDelete = true }))
                        }
                    }
                    actions.forEachIndexed { idx, (icon, label, click) ->
                        val danger = icon == "delete"
                        Surface(
                            onClick = click,
                            shape = bloomSplicedShape(idx, actions.size, outer = 22.dp, inner = 5.dp),
                            color = bloom.pane,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                            ) {
                                BloomArtIcon(icon, size = 20.dp, tint = if (danger) bloom.error else bloom.accent)
                                Text(label, style = MaterialTheme.typography.bodyLarge, color = if (danger) bloom.error else bloom.ink)
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DrawerProjectActionSheet(
    project: ProjectInfo,
    state: CenterUiState,
    deviceLabel: String?,
    initialBind: Boolean = false,
    onListDirs: (prefix: String, hostId: String) -> Unit,
    onOpenBoard: () -> Unit,
    onBindFolder: (String) -> Unit,
    onEditFolder: (String, String, Boolean) -> Unit,
    onStart: (String, String) -> Unit,
    onRename: (String) -> Unit,
    onArchive: () -> Unit,
    onRestore: () -> Unit,
    onDelete: () -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val canBind = !project.isArchived
    val adding = !project.taskProject
    var hostId by remember(project.id, adding) { mutableStateOf(project.hostId ?: "local") }
    val devices = state.workspaceHosts(project.id)
    val hostOnline = state.connected && if (adding) devices.any { it.id == hostId }
        else (state.hostById(hostId)?.connected ?: true)
    var renaming by remember { mutableStateOf(false) }
    var bindingFolder by remember(project.id, initialBind) { mutableStateOf(initialBind && canBind) }
    var bindPath by remember(project.id, adding) { mutableStateOf(if (adding) "" else "~/") }
    var renameText by remember(project.name) { mutableStateOf(project.name) }
    var confirmingDelete by remember { mutableStateOf(false) }

    LaunchedEffect(bindingFolder, bindPath, hostId, hostOnline) {
        if (bindingFolder && hostOnline && bindPath.isNotBlank()) {
            delay(120)
            onListDirs(bindPath, hostId)
        }
    }

    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().bloomSheetScroll().padding(horizontal = 16.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(project.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Text(
                text = listOfNotNull(deviceLabel, project.root.takeIf { it.isNotBlank() }).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = bloom.dim,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            when {
                bindingFolder && canBind -> {
                    Text(if (adding) UiText.project_folders_hint else UiText.bind_folder_hint, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                    if (adding) {
                        project.allFolders.forEachIndexed { i, folder ->
                            val device = state.hostById(folder.hostId)
                            val available = state.connected && devices.any { it.id == folder.hostId }
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    "${device?.label ?: folder.hostId} · ${folder.path}",
                                    modifier = Modifier.weight(1f).clickable(enabled = available) {
                                        onDismiss()
                                        onStart(folder.hostId, folder.path)
                                    }.padding(vertical = 10.dp),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = if (available) bloom.ink else bloom.dim,
                                )
                                if (i > 0) BloomSelectPill(UiText.remove_project_folder, false) {
                                    if (state.connected) onEditFolder(folder.hostId, folder.path, false)
                                }
                            }
                        }
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            devices.forEach { device ->
                                BloomSelectPill(device.label, device.id == hostId) {
                                    if (hostId != device.id) bindPath = ""
                                    hostId = device.id
                                }
                            }
                        }
                    }
                    Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                        Box(Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                            if (bindPath.isEmpty()) Text(UiText.folder_path, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                            BasicTextField(
                                value = bindPath,
                                onValueChange = { bindPath = it },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontFamily = FontFamily.Monospace),
                                cursorBrush = SolidColor(bloom.accent),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                    if (!hostOnline) Text(UiText.device_offline, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                    val parent = parentFolder(bindPath)
                    if (parent != bindPath) BloomSelectPill("↑ $parent", false) { bindPath = parent }
                    if (hostOnline && state.dirHostId == hostId && state.dirPrefix == bindPath) {
                        if (state.dirLoading) Text(UiText.loading_folders, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                        state.dirError?.let { error ->
                            Text(error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                            BloomSelectPill(UiText.retry, false) { onListDirs(bindPath, hostId) }
                        }
                    }
                    if (hostOnline && (state.dirHostId == null || state.dirHostId == hostId) &&
                        state.dirPrefix == bindPath && state.dirSuggestions.isNotEmpty()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().heightIn(max = 170.dp).verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            val dirs = state.dirSuggestions
                            dirs.forEachIndexed { idx, dir ->
                                Surface(
                                    onClick = { bindPath = dir },
                                    shape = bloomSplicedShape(idx, dirs.size, outer = 18.dp, inner = 5.dp),
                                    color = bloom.pane,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(Icons.Rounded.Folder, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.accent)
                                        Text(dir, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Surface(
                            onClick = { if (initialBind) onDismiss() else bindingFolder = false },
                            shape = CircleShape,
                            color = bloom.pane,
                            modifier = Modifier.weight(1f).height(44.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) { Text(UiText.cancel, color = bloom.dim) }
                        }
                        Button(
                            enabled = hostOnline && bindPath.isNotBlank(),
                            onClick = {
                                if (adding) onEditFolder(hostId, bindPath.trim(), true)
                                else onBindFolder(bindPath.trim())
                                onDismiss()
                            },
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                            modifier = Modifier.weight(1.3f).height(44.dp),
                        ) { Text(if (adding) UiText.add_project_folder else UiText.bind_folder, fontWeight = FontWeight.SemiBold) }
                    }
                }
                renaming -> {
                    Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                        Box(Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                            BasicTextField(
                                value = renameText,
                                onValueChange = { renameText = it },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                                cursorBrush = SolidColor(bloom.accent),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Surface(onClick = { renaming = false }, shape = CircleShape, color = bloom.pane, modifier = Modifier.weight(1f).height(44.dp)) {
                            Box(contentAlignment = Alignment.Center) { Text(UiText.cancel, color = bloom.dim) }
                        }
                        Button(
                            enabled = renameText.isNotBlank(),
                            onClick = { onRename(renameText.trim()); onDismiss() },
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                            modifier = Modifier.weight(1.3f).height(44.dp),
                        ) { Text(UiText.save_name) }
                    }
                }
                confirmingDelete -> {
                    Surface(shape = BloomShape(22.dp), color = bloom.mix(bloom.error, bloom.pane, 0.14f), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(UiText.delete_project_and_all_its_sessions(project.name), style = MaterialTheme.typography.bodyMedium, color = bloom.error, fontWeight = FontWeight.SemiBold)
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Surface(onClick = { confirmingDelete = false }, shape = CircleShape, color = bloom.pane, modifier = Modifier.weight(1f).height(42.dp)) {
                                    Box(contentAlignment = Alignment.Center) { Text(UiText.cancel, color = bloom.dim) }
                                }
                                Button(
                                    onClick = { onDelete(); onDismiss() },
                                    shape = CircleShape,
                                    colors = ButtonDefaults.buttonColors(containerColor = bloom.error, contentColor = Color.White),
                                    modifier = Modifier.weight(1f).height(42.dp),
                                ) { Text(UiText.delete_project) }
                            }
                        }
                    }
                }
                else -> {
                    val actions = buildList {
                        add(Triple("view_kanban", UiText.open_project_board) { onOpenBoard(); onDismiss() })
                        if (canBind) add(Triple("folder_open", if (adding) UiText.project_folders else UiText.bind_folder) { bindingFolder = true })
                        add(Triple("edit", UiText.rename_project) { renaming = true })
                        if (project.isArchived) add(Triple("unarchive", UiText.restore_project) { onRestore(); onDismiss() })
                        else add(Triple("archive", UiText.archive_project) { onArchive(); onDismiss() })
                        add(Triple("delete", UiText.delete_project) { confirmingDelete = true })
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        actions.forEachIndexed { idx, (icon, label, click) ->
                            val danger = icon == "delete"
                            Surface(
                                onClick = click,
                                shape = bloomSplicedShape(idx, actions.size, outer = 22.dp, inner = 5.dp),
                                color = bloom.pane,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                ) {
                                    BloomArtIcon(icon, size = 20.dp, tint = if (danger) bloom.error else bloom.accent)
                                    Text(label, style = MaterialTheme.typography.bodyLarge, color = if (danger) bloom.error else bloom.ink)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

internal suspend fun submitDrawerSearch(query: String, connected: Boolean, send: (String) -> Unit) {
    val trimmed = query.trim()
    if (!connected || trimmed.isEmpty()) return
    delay(220L)
    send(trimmed)
}

@Composable
private fun DrawerStatusDot(busy: Boolean, selected: Boolean) {
    val bloom = LocalBloomColors.current
    Box(Modifier.size(9.dp).clip(CircleShape).background(
        if (busy) bloom.accent else (if (selected) bloom.selink else bloom.dim).copy(alpha = .42f)))
}

private fun drawerTime(timestamp: Long): String {
    val time = formatRelativeTime(timestamp)
    return if (time.lastOrNull() in listOf('m', 'h', 'd')) UiText.ago(time) else time
}
