package fogsong.yoke.ui.screens.stage

import android.widget.Toast
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import fogsong.yoke.core.UiText
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.surface.PeerRoute
import fogsong.yoke.surface.SurfacePeerViewer
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomFileIcon
import fogsong.yoke.ui.components.MarkdownImageCard
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.PdfViewerPane
import fogsong.yoke.ui.components.copyToClipboard
import fogsong.yoke.ui.screens.board.BoardScreen
import fogsong.yoke.ui.screens.chat.components.PluginStatePlaceholder
import fogsong.yoke.ui.screens.chat.components.PluginWebView
import fogsong.yoke.ui.screens.chat.components.PluginWidget
import fogsong.yoke.ui.screens.files.BloomCodeView
import fogsong.yoke.ui.screens.files.BloomUnifiedDiffView
import fogsong.yoke.ui.screens.files.FileReadFailure
import fogsong.yoke.ui.screens.files.FilesScreen
import fogsong.yoke.ui.screens.files.FilesViewModel
import fogsong.yoke.ui.screens.surface.LiveViewportPane
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.bloomPressScale
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Equal-citizen Content Stage rendering PluginView, File, Diff, Board, and Live Screen tabs
 * with WebView and scroll-state keep-alive across tab switches, mobile page swipes, and `⇄` swaps.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun StagePane(
    workspace: WorkspaceInfo?,
    stageState: WorkspaceStageState,
    centerState: CenterUiState,
    client: CenterClient,
    imageLoader: ImageLoader,
    isTablet: Boolean,
    standalone: Boolean,
    showDrawerMenuButton: Boolean,
    onOpenDrawer: () -> Unit,
    onSelectTab: (String) -> Unit,
    onCloseTab: (String) -> Unit,
    onCloseOthers: (String) -> Unit,
    onCloseToLeft: (String) -> Unit,
    onCloseToRight: (String) -> Unit,
    onCloseAll: () -> Unit,
    onTogglePin: (String) -> Unit,
    onSwapSides: () -> Unit,
    onToggleMaximize: () -> Unit,
    onSwitchToChat: () -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onOpenFileTab: (StageTab.File) -> Unit,
    onQuoteToChat: (String) -> Unit,
    onSendPluginChat: suspend (String, Boolean) -> Boolean,
    onDownload: (String, String?, String, Long) -> Unit,
    pluginReplies: Flow<JSONObject> = emptyFlow(),
    headerGestureModifier: Modifier = Modifier,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val activeTab = stageState.activeTab
    val reloadTicks = remember(workspace?.id) { mutableStateMapOf<String, Int>() }
    val fileViewModels = remember(workspace?.id) { mutableStateMapOf<String, FilesViewModel>() }
    val diffCache = remember(workspace?.id) { mutableStateMapOf<String, StageDiffCacheEntry>() }

    // Clean up cached ViewModels for tabs that were closed.
    val openKeys = remember(stageState.tabs) { stageState.tabs.mapTo(hashSetOf()) { it.key } }
    LaunchedEffect(openKeys) {
        fileViewModels.keys.retainAll(openKeys)
        diffCache.keys.retainAll(openKeys)
        reloadTicks.keys.retainAll(openKeys)
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(bloom.bg)
            .statusBarsPadding(),
    ) {
        // Single-row compact multi-tab bar (full-width swipeable on phone via headerGestureModifier)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(headerGestureModifier)
                .padding(start = 8.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (showDrawerMenuButton) {
                val menuInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onOpenDrawer,
                    interactionSource = menuInteraction,
                    shape = CircleShape,
                    color = bloom.bg,
                    modifier = Modifier
                        .size(38.dp)
                        .bloomPressScale(menuInteraction, 0.90f)
                        .semantics { contentDescription = UiText.plugin_open_workspaces },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        BloomArtIcon("menu", size = 23.dp, tint = bloom.ink)
                    }
                }
            }

            if (stageState.tabs.isEmpty()) {
                Text(
                    text = UiText.stage_label,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.dim,
                    modifier = Modifier.weight(1f).padding(horizontal = 6.dp),
                )
            } else {
                LazyRow(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    contentPadding = PaddingValues(horizontal = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    items(stageState.tabs, key = { it.key }) { tab ->
                        val selected = tab.key == activeTab?.key
                        val canCloseSingle = !(standalone && stageState.tabs.size == 1 && tab is StageTab.PluginView)
                        var menuOpen by remember(tab.key) { mutableStateOf(false) }

                        Box {
                            Surface(
                                shape = BloomShape(14.dp),
                                color = if (selected) bloom.sel else bloom.pane,
                                modifier = Modifier
                                    .height(34.dp)
                                    .widthIn(min = 64.dp, max = 188.dp)
                                    .clip(BloomShape(14.dp))
                                    .combinedClickable(
                                        interactionSource = remember(tab.key) { MutableInteractionSource() },
                                        indication = null,
                                        onClick = { onSelectTab(tab.key) },
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            menuOpen = true
                                        },
                                    ),
                            ) {
                                Row(
                                    modifier = Modifier.padding(
                                        start = 9.dp,
                                        end = if (canCloseSingle && (selected || isTablet)) 5.dp else 10.dp,
                                    ),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    StageTabIcon(tab, selected)
                                    Text(
                                        text = tab.title,
                                        fontSize = 12.5.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                        color = if (selected) bloom.selink else bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (tab.pinned) {
                                        BloomArtIcon(
                                            name = "push_pin",
                                            size = 13.dp,
                                            tint = if (selected) bloom.selink else bloom.accent,
                                        )
                                    }
                                    if (canCloseSingle && (selected || isTablet)) {
                                        Box(
                                            modifier = Modifier
                                                .size(22.dp)
                                                .clip(CircleShape)
                                                .combinedClickable(
                                                    interactionSource = remember(tab.key) { MutableInteractionSource() },
                                                    indication = null,
                                                    onClick = { onCloseTab(tab.key) },
                                                )
                                                .semantics { contentDescription = UiText.close_tab },
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            BloomArtIcon(
                                                name = "close",
                                                size = 13.dp,
                                                tint = if (selected) bloom.selink.copy(alpha = 0.8f) else bloom.dim,
                                            )
                                        }
                                    }
                                }
                            }

                            DropdownMenu(
                                expanded = menuOpen,
                                onDismissRequest = { menuOpen = false },
                                shape = BloomShape(16.dp),
                                containerColor = bloom.pane,
                            ) {
                                DropdownMenuItem(
                                    text = { Text(if (tab.pinned) UiText.unpin_tab else UiText.pin_tab, color = bloom.ink) },
                                    onClick = { menuOpen = false; onTogglePin(tab.key) },
                                )
                                if (canCloseSingle) {
                                    DropdownMenuItem(
                                        text = { Text(UiText.close_tab, color = bloom.ink) },
                                        onClick = { menuOpen = false; onCloseTab(tab.key) },
                                    )
                                }
                                if (stageState.tabs.size > 1) {
                                    DropdownMenuItem(
                                        text = { Text(UiText.close_other_tabs, color = bloom.ink) },
                                        onClick = { menuOpen = false; onCloseOthers(tab.key) },
                                    )
                                    val idx = stageState.tabs.indexOfFirst { it.key == tab.key }
                                    if (idx > 0) {
                                        DropdownMenuItem(
                                            text = { Text(UiText.close_tabs_to_left, color = bloom.ink) },
                                            onClick = { menuOpen = false; onCloseToLeft(tab.key) },
                                        )
                                    }
                                    if (idx in 0 until stageState.tabs.lastIndex) {
                                        DropdownMenuItem(
                                            text = { Text(UiText.close_tabs_to_right, color = bloom.ink) },
                                            onClick = { menuOpen = false; onCloseToRight(tab.key) },
                                        )
                                    }
                                    DropdownMenuItem(
                                        text = { Text(UiText.close_all_tabs, color = bloom.error) },
                                        onClick = { menuOpen = false; onCloseAll() },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Right compact controls: Reload, ⇄ Swap, Maximize (tablet) / Switch to Chat (phone)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (activeTab != null && activeTab !is StageTab.Board) {
                    StageHeaderIconButton(
                        iconName = "refresh",
                        description = UiText.plugin_reload,
                        onClick = {
                            val next = (reloadTicks[activeTab.key] ?: 0) + 1
                            reloadTicks[activeTab.key] = next
                            when (activeTab) {
                                is StageTab.PluginView -> client.refreshPluginState(activeTab.workspaceId)
                                is StageTab.File -> fileViewModels[activeTab.key]?.refresh()
                                is StageTab.Diff -> diffCache.remove(activeTab.key)
                                is StageTab.Screen -> client.requestSurfaceSnapshot(activeTab.hostId, activeTab.surfaceId)
                                is StageTab.Board -> Unit
                            }
                        },
                    )
                }

                if (!standalone) {
                    StageHeaderIconButton(
                        iconName = "swap_horiz",
                        description = UiText.swap_stage_sides,
                        onClick = onSwapSides,
                    )
                    if (isTablet) {
                        StageHeaderIconButton(
                            iconName = if (stageState.maximized) "close_fullscreen" else "open_in_full",
                            description = if (stageState.maximized) UiText.restore_stage else UiText.maximize_stage,
                            onClick = onToggleMaximize,
                        )
                    } else {
                        StageHeaderIconButton(
                            iconName = "chat_bubble",
                            description = UiText.switch_to_chat,
                            onClick = onSwitchToChat,
                        )
                    }
                }
            }
        }

        HorizontalDivider(thickness = 1.dp, color = bloom.rule)

        // Stage Body with strict WebView & scroll keep-alive
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .background(bloom.bg),
        ) {
            if (activeTab == null) {
                Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text(UiText.stage_empty, style = MaterialTheme.typography.bodyMedium, color = bloom.dim)
                }
            } else {
                // Keep all mounted PluginView tabs alive in the composition tree so WebViews never destroy/reload when switching tabs!
                val pluginTabs = stageState.tabs.filterIsInstance<StageTab.PluginView>()
                for (pluginTab in pluginTabs) {
                    val isCurrent = activeTab.key == pluginTab.key
                    key(pluginTab.key) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .zIndex(if (isCurrent) 1f else 0f)
                                .graphicsLayer {
                                    alpha = if (isCurrent) 1f else 0f
                                    translationX = if (isCurrent) 0f else 100_000f
                                },
                        ) {
                            StagePluginViewContent(
                                tab = pluginTab,
                                centerState = centerState,
                                client = client,
                                standalone = standalone,
                                reloadTick = reloadTicks[pluginTab.key] ?: 0,
                                onSendChat = onSendPluginChat,
                                pluginReplies = pluginReplies,
                            )
                        }
                    }
                }

                // Render active non-PluginView tab on top.
                if (activeTab !is StageTab.PluginView) {
                    Box(Modifier.fillMaxSize().zIndex(2f).background(bloom.bg)) {
                        key(activeTab.key) {
                            when (activeTab) {
                                is StageTab.File -> StageFileContent(
                                    tab = activeTab,
                                    client = client,
                                    imageLoader = imageLoader,
                                    cachedVm = fileViewModels.getOrPut(activeTab.key) {
                                        FilesViewModel(
                                            workspaceId = activeTab.rootId,
                                            initialPath = activeTab.path,
                                            client = client,
                                            initialTab = 0,
                                            isProject = activeTab.isProject,
                                            shared = activeTab.shared,
                                        )
                                    },
                                    onQuoteToChat = onQuoteToChat,
                                    onDownload = { url, name, size -> onDownload(url, name, activeTab.rootName, size) },
                                    onOpenFileTab = onOpenFileTab,
                                )
                                is StageTab.Diff -> StageDiffContent(
                                    tab = activeTab,
                                    client = client,
                                    reloadTick = reloadTicks[activeTab.key] ?: 0,
                                    cache = diffCache,
                                    onQuoteToChat = onQuoteToChat,
                                    onOpenSourceFile = { path ->
                                        val wsName = centerState.workspaceById(activeTab.workspaceId)?.name ?: activeTab.workspaceId
                                        onOpenFileTab(StageTab.File(activeTab.workspaceId, wsName, path))
                                    },
                                )
                                is StageTab.Board -> {
                                    val project = centerState.projectById(activeTab.projectId)
                                    if (project != null) {
                                        BoardScreen(
                                            project = project,
                                            issueModules = centerState.issues[project.id].orEmpty(),
                                            loadNote = { path -> client.fetchFile(project.id, path, isProject = true) },
                                            onOpenFile = { path ->
                                                onOpenFileTab(
                                                    StageTab.File(
                                                        rootId = project.id,
                                                        rootName = project.name,
                                                        path = path,
                                                        isProject = true,
                                                    ),
                                                )
                                            },
                                            onBack = { onCloseTab(activeTab.key) },
                                            onOpenWorkspace = onOpenWorkspace,
                                        )
                                    } else {
                                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                            Text(UiText.no_results, color = bloom.dim)
                                        }
                                    }
                                }
                                is StageTab.Screen -> StageScreenContent(
                                    tab = activeTab,
                                    centerState = centerState,
                                    client = client,
                                )
                                is StageTab.PluginView -> Unit
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StageHeaderIconButton(
    iconName: String,
    description: String,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val interaction = remember { MutableInteractionSource() }
    Surface(
        onClick = onClick,
        interactionSource = interaction,
        shape = CircleShape,
        color = bloom.soft,
        modifier = Modifier
            .size(34.dp)
            .bloomPressScale(interaction, 0.90f)
            .semantics { contentDescription = description },
    ) {
        Box(contentAlignment = Alignment.Center) {
            BloomArtIcon(iconName, size = 18.dp, tint = bloom.ink)
        }
    }
}

@Composable
private fun StageTabIcon(tab: StageTab, selected: Boolean) {
    val bloom = LocalBloomColors.current
    val tint = if (selected) bloom.selink else bloom.strong
    when (tab) {
        is StageTab.PluginView -> BloomArtIcon("view_quilt", size = 15.dp, tint = tint)
        is StageTab.File -> BloomFileIcon(name = tab.title, isDir = tab.deviceBrowser || tab.path == ".")
        is StageTab.Diff -> BloomArtIcon("changes", size = 15.dp, tint = tint)
        is StageTab.Board -> BloomArtIcon("view_kanban", size = 15.dp, tint = tint)
        is StageTab.Screen -> BloomArtIcon("devices", size = 15.dp, tint = tint)
    }
}

@Composable
private fun StagePluginViewContent(
    tab: StageTab.PluginView,
    centerState: CenterUiState,
    client: CenterClient,
    standalone: Boolean,
    reloadTick: Int,
    onSendChat: suspend (String, Boolean) -> Boolean,
    pluginReplies: Flow<JSONObject>,
) {
    val bloom = LocalBloomColors.current
    val ws = centerState.workspaceById(tab.workspaceId)
    val pluginState = centerState.pluginStates[tab.workspaceId]
    val widget = pluginState?.view
    val host = centerState.hostById(ws?.hostId)
    val online = centerState.connected && (host?.connected != false) && ws?.isArchived != true

    LaunchedEffect(tab.workspaceId, centerState.connected, pluginState == null) {
        if (centerState.connected && pluginState == null) {
            client.refreshPluginState(tab.workspaceId)
        }
    }

    Surface(
        color = bloom.pane,
        modifier = Modifier.fillMaxSize(),
    ) {
        if (widget?.webApp != null) {
            key(tab.workspaceId, widget.id, widget.hash) {
                PluginWebView(
                    widget = widget,
                    workspaceId = tab.workspaceId,
                    assets = pluginState.webAssets,
                    actionReply = pluginState.actionReply,
                    online = online,
                    send = client::sendJson,
                    sendChat = if (standalone) null else onSendChat,
                    pluginReplies = pluginReplies,
                    reloadSignal = reloadTick,
                    onRetryState = { client.refreshPluginState(tab.workspaceId) },
                    modifier = Modifier.fillMaxSize().navigationBarsPadding(),
                )
            }
        } else if (widget == null) {
            PluginStatePlaceholder(
                loading = pluginState == null && online,
                message = if (pluginState == null && online) UiText.plugin_loading else UiText.plugin_unavailable,
                onRetry = if (pluginState != null || !online) {
                    { client.refreshPluginState(tab.workspaceId) }
                } else null,
                modifier = Modifier.fillMaxSize().navigationBarsPadding(),
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(14.dp)
                    .navigationBarsPadding(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                key(tab.workspaceId, widget.id, widget.hash) {
                    PluginWidget(widget, tab.workspaceId, online, client::sendJson, null)
                }
            }
        }
    }
}

@Composable
private fun StageFileContent(
    tab: StageTab.File,
    client: CenterClient,
    imageLoader: ImageLoader,
    cachedVm: FilesViewModel,
    onQuoteToChat: (String) -> Unit,
    onDownload: (String, String?, Long) -> Unit,
    onOpenFileTab: (StageTab.File) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val context = LocalContext.current

    // Device folder browsers reuse the full directory navigator experience directly inside Stage.
    if (tab.deviceBrowser) {
        FilesScreen(
            rootId = tab.rootId,
            rootName = tab.rootName,
            isProject = tab.isProject,
            shared = tab.shared,
            initialPath = tab.path,
            initialTab = 0,
            client = client,
            imageLoader = imageLoader,
            onDownload = onDownload,
            onBack = {},
            deviceBrowser = true,
        )
        return
    }

    val ui by cachedVm.state.collectAsState()
    val currentPath = ui.currentPath
    var markdownSourceMode by remember(tab.key, currentPath) { mutableStateOf(false) }

    LaunchedEffect(cachedVm, currentPath, ui.reloadTick) {
        if (ui.fileResult == null && ui.pdfBytes == null && ui.pdfError == null) {
            cachedVm.loadCurrentPath()
        } else if (ui.reloadTick > 0) {
            cachedVm.loadCurrentPath()
        }
    }

    val isMarkdown = currentPath.endsWith(".md", ignoreCase = true) || currentPath.endsWith(".mdx", ignoreCase = true)
    val res = ui.fileResult
    val isFileLoaded = ui.isPdfPath || (res != null && !res.isDirectory && res.error == null)

    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        // Compact file path + Copy / Preview-Source / Download bar
        Surface(
            shape = BloomShape(18.dp),
            color = bloom.pane,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = if (currentPath == ".") "/" else currentPath,
                    fontSize = 12.5.sp,
                    fontFamily = FontFamily.Monospace,
                    color = bloom.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (isFileLoaded && isMarkdown && res?.content != null) {
                    Surface(
                        onClick = { markdownSourceMode = !markdownSourceMode },
                        shape = BloomShape(14.dp),
                        color = if (markdownSourceMode) bloom.sel else bloom.soft,
                    ) {
                        Text(
                            text = if (markdownSourceMode) UiText.preview else UiText.source,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (markdownSourceMode) bloom.selink else bloom.strong,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        )
                    }
                }
                if (isFileLoaded && res?.content != null) {
                    Surface(
                        onClick = {
                            copyToClipboard(context, currentPath, res.content)
                            Toast.makeText(context, UiText.file_contents_copied, Toast.LENGTH_SHORT).show()
                        },
                        shape = BloomShape(14.dp),
                        color = bloom.soft,
                    ) {
                        Text(
                            text = UiText.copy,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.strong,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        )
                    }
                }
                if (isFileLoaded) {
                    client.rawFileUrl(tab.rootId, currentPath, tab.isProject, tab.shared)?.let { rawUrl ->
                        Surface(
                            onClick = {
                                onDownload(rawUrl, currentPath.substringAfterLast('/'), tab.shared?.file?.size ?: res?.size ?: -1L)
                                Toast.makeText(context, UiText.added_to_downloads, Toast.LENGTH_SHORT).show()
                            },
                            shape = BloomShape(14.dp),
                            color = bloom.soft,
                        ) {
                            Text(
                                text = "↓",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                color = bloom.strong,
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            )
                        }
                    }
                }
            }
        }

        ui.truncationNotice?.let { notice ->
            Surface(
                shape = BloomShape(14.dp),
                color = bloom.sel,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp),
            ) {
                Text(notice, color = bloom.selink, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
            }
        }

        when {
            ui.loadingFile -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = bloom.accent)
            }
            ui.isPdfPath && ui.pdfError != null -> FileReadFailure(ui.pdfError.orEmpty(), cachedVm::refresh)
            ui.isPdfPath && ui.pdfBytes != null -> PdfViewerPane(
                pdfBytes = ui.pdfBytes!!,
                modifier = Modifier.fillMaxSize().padding(horizontal = 10.dp),
            )
            res?.error != null -> FileReadFailure(res.error, cachedVm::refresh)
            res?.isDirectory == true -> {
                FilesScreen(
                    rootId = tab.rootId,
                    rootName = tab.rootName,
                    isProject = tab.isProject,
                    shared = tab.shared,
                    initialPath = currentPath,
                    initialTab = 0,
                    client = client,
                    imageLoader = imageLoader,
                    onDownload = onDownload,
                    onBack = {},
                )
            }
            res?.isImage == true -> {
                val rawUrl = client.rawFileUrl(tab.rootId, currentPath, tab.isProject, tab.shared)
                if (rawUrl != null) {
                    Box(Modifier.fillMaxSize().padding(14.dp)) {
                        MarkdownImageCard(currentPath.substringAfterLast('/'), rawUrl, imageLoader) { url, name ->
                            onDownload(url, name, -1L)
                        }
                    }
                }
            }
            res?.content != null -> {
                if (isMarkdown && !markdownSourceMode) {
                    Surface(
                        color = bloom.pane,
                        shape = BloomShape(topStart = 22.dp, topEnd = 22.dp),
                        modifier = Modifier.fillMaxSize().padding(top = 4.dp),
                    ) {
                        Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
                            MarkdownView(
                                markdown = res.content,
                                imageLoader = imageLoader,
                                onOpenFile = { linked ->
                                    onOpenFileTab(StageTab.File(tab.rootId, tab.rootName, linked, tab.isProject))
                                },
                                onDownloadUrl = { url, name -> onDownload(url, name, -1L) },
                            )
                        }
                    }
                } else {
                    BloomCodeView(
                        content = res.content,
                        extension = currentPath.substringAfterLast('.', ""),
                        isDark = semantic.isDark,
                        filePath = currentPath,
                        onQuoteLines = onQuoteToChat,
                    )
                }
            }
            else -> {
                Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text(UiText.binary_file_tap_above_to_download, color = bloom.dim)
                }
            }
        }
    }
}

private data class StageDiffCacheEntry(
    val text: String?,
    val truncated: Boolean,
    val error: String?,
)

@Composable
private fun StageDiffContent(
    tab: StageTab.Diff,
    client: CenterClient,
    reloadTick: Int,
    cache: MutableMap<String, StageDiffCacheEntry>,
    onQuoteToChat: (String) -> Unit,
    onOpenSourceFile: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    var loading by remember(tab.key) { mutableStateOf(false) }
    val cached = cache[tab.key]

    LaunchedEffect(tab.key, reloadTick) {
        if (cache.containsKey(tab.key) && reloadTick == 0) return@LaunchedEffect
        loading = true
        val res = client.fetchFileDiff(tab.workspaceId, tab.file, tab.against)
        cache[tab.key] = StageDiffCacheEntry(
            text = res.getOrNull()?.text,
            truncated = res.getOrNull()?.truncated == true,
            error = res.exceptionOrNull()?.message,
        )
        loading = false
    }

    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Surface(
            shape = BloomShape(18.dp),
            color = bloom.pane,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = tab.file.path,
                        fontSize = 12.5.sp,
                        fontFamily = FontFamily.Monospace,
                        color = bloom.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        tab.file.added?.takeIf { it > 0 }?.let {
                            Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                        tab.file.removed?.takeIf { it > 0 }?.let {
                            Text("−$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                if (tab.file.status != "deleted") {
                    Surface(
                        onClick = { onOpenSourceFile(tab.file.path) },
                        shape = BloomShape(14.dp),
                        color = bloom.soft,
                    ) {
                        Text(
                            text = UiText.label_file,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.strong,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                }
            }
        }

        if (cached?.truncated == true) {
            Surface(
                shape = BloomShape(14.dp),
                color = bloom.sel,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp),
            ) {
                Text(UiText.only_the_first_part_of_the_diff, color = bloom.selink, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
            }
        }

        when {
            loading && cached == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = bloom.accent)
            }
            cached?.error != null -> FileReadFailure(cached.error) { cache.remove(tab.key) }
            else -> BloomUnifiedDiffView(
                diffText = cached?.text.orEmpty(),
                extension = tab.file.path.substringAfterLast('.', ""),
                isDark = semantic.isDark,
                filePath = tab.file.path,
                onQuoteLines = onQuoteToChat,
            )
        }
    }
}

@Composable
private fun StageScreenContent(
    tab: StageTab.Screen,
    centerState: CenterUiState,
    client: CenterClient,
) {
    val bloom = LocalBloomColors.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val appContext = LocalContext.current.applicationContext
    val surface = remember(centerState.surfaces, tab.hostId, tab.surfaceId) {
        centerState.surfaces.firstOrNull { it.hostId == tab.hostId && it.id == tab.surfaceId }
    }

    LaunchedEffect(centerState.connected, tab.hostId, tab.surfaceId) {
        if (centerState.connected) {
            client.listSurfaces()
            client.watchSurface(tab.hostId, tab.surfaceId, tier = "server")
        }
    }

    LaunchedEffect(
        centerState.connected,
        surface?.hostId,
        surface?.id,
        surface?.available,
        surface?.projection,
        lifecycle,
    ) {
        val target = surface ?: return@LaunchedEffect
        if (!centerState.connected || !target.available || (target.projection != null && target.projection != "active")) {
            return@LaunchedEffect
        }
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            client.bindSurface(target.hostId, target.id, "server")
            launch {
                while (isActive) {
                    client.requestSurfaceSnapshot(target.hostId, target.id)
                    delay(1500)
                }
            }
            for (route in PeerRoute.entries) {
                try {
                    SurfacePeerViewer(client, target.hostId, target.id).stream(appContext, route)
                } catch (failure: Exception) {
                    currentCoroutineContext().ensureActive()
                    android.util.Log.w("StageSurface", "Route ${route.wire} failed: ${failure.javaClass.simpleName}")
                } catch (failure: LinkageError) {
                    android.util.Log.w("StageSurface", "WebRTC unavailable", failure)
                    client.bindSurface(target.hostId, target.id, "server")
                    break
                }
                client.bindSurface(target.hostId, target.id, "server")
            }
        }
    }

    DisposableEffect(tab.hostId, tab.surfaceId) {
        onDispose {
            client.unwatchSurface(tab.hostId, tab.surfaceId)
        }
    }

    if (surface != null) {
        LiveViewportPane(
            surface = surface,
            state = centerState,
            client = client,
            modifier = Modifier.fillMaxSize().navigationBarsPadding(),
        )
    } else {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent)
                Text(UiText.waiting_for_the_first_frame, color = bloom.dim, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}
