package fogsong.yoke.ui.screens.stage

import android.widget.Toast
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.runtime.CompositionLocalProvider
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
import fogsong.yoke.logic.FileTargetResolver
import fogsong.yoke.logic.ResolvedFileTarget
import fogsong.yoke.logic.markdown.FileRefMatcher
import fogsong.yoke.logic.markdown.ParsedFileRef
import fogsong.yoke.surface.watchRemoteSurface
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomFileIcon
import fogsong.yoke.ui.components.HtmlFilePreview
import fogsong.yoke.ui.components.LocalMarkdownImageResolver
import fogsong.yoke.ui.components.MAX_HTML_PREVIEW_ASSET_BYTES
import fogsong.yoke.ui.components.MAX_HTML_PREVIEW_BYTES
import fogsong.yoke.ui.components.MarkdownView
import fogsong.yoke.ui.components.PdfViewerPane
import fogsong.yoke.ui.components.StageImageViewer
import fogsong.yoke.ui.components.copyToClipboard
import fogsong.yoke.ui.components.isHtmlPath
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
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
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
    onOpenFileRef: ((ref: ParsedFileRef, sourceWorkspaceId: String?) -> Unit)? = null,
    onQuoteToChat: (String) -> Unit,
    onAskPdf: fogsong.yoke.ui.components.PdfAskCallback? = null,
    onJumpToMessage: ((workspaceId: String, messageId: String) -> Unit)? = null,
    onSendPluginChat: suspend (String, Boolean) -> Boolean,
    onDownload: (String, String?, String, Long) -> Unit,
    pluginReplies: Flow<JSONObject> = emptyFlow(),
    autoTakeoverRemote: Boolean = true,
    onToggleAutoTakeoverRemote: ((Boolean) -> Unit)? = null,
    headerGestureModifier: Modifier = Modifier,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val activeTab = stageState.activeTab
    val reloadTicks = remember { mutableStateMapOf<String, Int>() }
    val fileViewModels = remember { mutableStateMapOf<String, FilesViewModel>() }
    val diffCache = remember { mutableStateMapOf<String, StageDiffCacheEntry>() }

    // Bound in-memory ViewModel maps while keeping recently visited tabs across conversation switches
    // (actual file/diff bytes live in CenterClient.contentCache for instant 0 ms re-hydration).
    LaunchedEffect(fileViewModels.size) {
        if (fileViewModels.size > 36) {
            val openKeys = stageState.tabs.mapTo(hashSetOf()) { it.key }
            val evict = fileViewModels.keys.filterNot { it in openKeys }.take(fileViewModels.size - 24)
            evict.forEach(fileViewModels::remove)
        }
    }
    LaunchedEffect(diffCache.size) {
        if (diffCache.size > 48) {
            val openKeys = stageState.tabs.mapTo(hashSetOf()) { it.key }
            val evict = diffCache.keys.filterNot { it in openKeys }.take(diffCache.size - 32)
            evict.forEach(diffCache::remove)
        }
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
                            val tabShape = BloomShape(9.dp)
                            Row(
                                modifier = Modifier
                                    .height(30.dp)
                                    .widthIn(min = 60.dp, max = 180.dp)
                                    .clip(tabShape)
                                    .background(if (selected) bloom.sel else Color.Transparent)
                                    .then(
                                        if (selected) Modifier.border(1.dp, bloom.rule, tabShape)
                                        else Modifier,
                                    )
                                    .combinedClickable(
                                        interactionSource = remember(tab.key) { MutableInteractionSource() },
                                        indication = null,
                                        onClick = { onSelectTab(tab.key) },
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            menuOpen = true
                                        },
                                    )
                                    .padding(
                                        start = 8.dp,
                                        end = if (canCloseSingle && (selected || isTablet)) 4.dp else 9.dp,
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                StageTabIcon(tab, selected)
                                Text(
                                    text = tab.title,
                                    fontSize = 12.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) bloom.selink else bloom.dim,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (tab.pinned) {
                                    BloomArtIcon(
                                        name = "push_pin",
                                        size = 12.dp,
                                        tint = if (selected) bloom.selink else bloom.accent,
                                    )
                                }
                                if (canCloseSingle && (selected || isTablet)) {
                                    Box(
                                        modifier = Modifier
                                            .size(20.dp)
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
                                            size = 12.dp,
                                            tint = if (selected) bloom.selink.copy(alpha = 0.75f) else bloom.mute,
                                        )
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
                                is StageTab.Screen -> client.refreshSurface(activeTab.hostId, activeTab.surfaceId)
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
                                isActiveTab = isCurrent,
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
                                    workspace = workspace,
                                    centerState = centerState,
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
                                    onAskPdf = onAskPdf,
                                    onJumpToMessage = onJumpToMessage,
                                    onDownload = { url, name, size -> onDownload(url, name, activeTab.rootName, size) },
                                    onOpenFileTab = onOpenFileTab,
                                    onOpenFileRef = { ref ->
                                        if (onOpenFileRef != null) {
                                            val sourceWsId = if (activeTab.isProject) workspace?.id else activeTab.rootId
                                            onOpenFileRef(ref, sourceWsId)
                                        } else {
                                            onOpenFileTab(
                                                StageTab.File(
                                                    activeTab.rootId,
                                                    activeTab.rootName,
                                                    ref.path,
                                                    activeTab.isProject,
                                                    line = ref.line,
                                                    endLine = ref.endLine,
                                                ),
                                            )
                                        }
                                    },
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
                                        val resolveBoardImage = remember(project.id, workspace?.id, centerState, client) {
                                            { rawRef: String ->
                                                val parsed = FileRefMatcher.parseTarget(rawRef)
                                                val p = parsed.path.replace('\\', '/')
                                                if (FileTargetResolver.isAbsolutePath(p) || p.startsWith("~")) {
                                                    val target = FileTargetResolver.resolve(rawRef, workspace?.id, centerState)
                                                    (target as? ResolvedFileTarget.Open)?.let {
                                                        client.rawFileUrl(it.rootId, it.path, it.isProject)
                                                    }
                                                } else {
                                                    client.rawFileUrl(project.id, p, isProject = true)
                                                }
                                            }
                                        }
                                        CompositionLocalProvider(LocalMarkdownImageResolver provides resolveBoardImage) {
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
                                                embeddedInStage = true,
                                                imageLoader = imageLoader,
                                            )
                                        }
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
                                    isVisible = isTablet || standalone || stageState.mobileFace == DualStageFace.STAGE,
                                    autoTakeoverRemote = autoTakeoverRemote,
                                    onToggleAutoTakeoverRemote = onToggleAutoTakeoverRemote,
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
    Box(
        modifier = Modifier
            .size(30.dp)
            .clip(BloomShape(8.dp))
            .bloomPressScale(interaction, 0.90f)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        BloomArtIcon(iconName, size = 17.dp, tint = bloom.dim)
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
    isActiveTab: Boolean,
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
                    isActiveTab = isActiveTab,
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
internal fun StageFileContent(
    tab: StageTab.File,
    workspace: WorkspaceInfo? = null,
    centerState: CenterUiState = CenterUiState(),
    client: CenterClient,
    imageLoader: ImageLoader,
    cachedVm: FilesViewModel,
    onQuoteToChat: (String) -> Unit,
    onAskPdf: fogsong.yoke.ui.components.PdfAskCallback? = null,
    onJumpToMessage: ((workspaceId: String, messageId: String) -> Unit)? = null,
    onDownload: (String, String?, Long) -> Unit,
    onOpenFileTab: (StageTab.File) -> Unit,
    onOpenFileRef: ((ParsedFileRef) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val context = LocalContext.current

    // Device folder browsers reuse the directory navigator directly inside Stage (without double header).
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
            embeddedInStage = true,
        )
        return
    }

    val ui by cachedVm.state.collectAsState()
    val currentPath = ui.currentPath
    val targetPath = remember(tab.path) { FileRefMatcher.parseTarget(tab.path).path.replace('\\', '/') }
    val isTargetPath = currentPath.replace('\\', '/') == targetPath
    val effectiveLine = tab.line.takeIf { isTargetPath }
    val effectiveEndLine = tab.endLine.takeIf { isTargetPath }
    var sourceMode by remember(tab.key, currentPath, tab.jumpNonce) {
        mutableStateOf(effectiveLine != null)
    }

    LaunchedEffect(tab.key, targetPath, tab.jumpNonce) {
        if (tab.jumpNonce > 0 && cachedVm.state.value.currentPath.replace('\\', '/') != targetPath) {
            cachedVm.openPath(targetPath)
        }
    }

    LaunchedEffect(cachedVm, currentPath, ui.reloadTick) {
        cachedVm.loadCurrentPath(forceRefresh = ui.reloadTick > 0)
    }

    val isMarkdown = currentPath.endsWith(".md", ignoreCase = true) || currentPath.endsWith(".mdx", ignoreCase = true)
    val isHtml = isHtmlPath(currentPath)
    val isPreviewable = isMarkdown || isHtml
    val res = ui.fileResult
    val isFileLoaded = ui.isPdfPath || (res != null && !res.isDirectory && res.error == null)
    val rawFileUrl = remember(tab.rootId, currentPath, tab.isProject, tab.shared, client) {
        client.rawFileUrl(tab.rootId, currentPath, tab.isProject, tab.shared)
    }
    val resolveMarkdownImage = remember(tab.rootId, tab.isProject, tab.shared, currentPath, workspace?.id, centerState, client) {
        { rawRef: String ->
            if (tab.shared != null) {
                val parsed = FileRefMatcher.parseTarget(rawRef)
                val p = parsed.path.replace('\\', '/')
                if (FileTargetResolver.isAbsolutePath(p) || p.startsWith("~")) null
                else {
                    val local = FileTargetResolver.resolveRelativeLink(currentPath, rawRef, shared = true)
                    client.rawFileUrl(tab.rootId, local.path, isProject = false, shared = tab.shared)
                }
            } else {
                val resolved = FileTargetResolver.resolveRelativeLink(currentPath, rawRef, isProject = tab.isProject)
                if (FileTargetResolver.isAbsolutePath(resolved.path) || resolved.path.startsWith("~")) {
                    val sourceWsId = if (tab.isProject) workspace?.id else tab.rootId
                    val target = FileTargetResolver.resolve(resolved, sourceWsId, centerState)
                    (target as? ResolvedFileTarget.Open)?.let { client.rawFileUrl(it.rootId, it.path, it.isProject) }
                } else {
                    client.rawFileUrl(tab.rootId, resolved.path, tab.isProject)
                }
            }
        }
    }

    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        // Flush low-noise monospace breadcrumb strip + ghost actions (zero floating boxes)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(bloom.bg)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = if (currentPath == ".") "/" else currentPath,
                fontSize = 11.5.sp,
                fontFamily = FontFamily.Monospace,
                color = bloom.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (isFileLoaded && isPreviewable && res?.content != null) {
                Text(
                    text = if (sourceMode) UiText.preview else UiText.source,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = if (sourceMode) bloom.selink else bloom.dim,
                    modifier = Modifier
                        .clip(BloomShape(6.dp))
                        .background(if (sourceMode) bloom.sel else Color.Transparent)
                        .clickable { sourceMode = !sourceMode }
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                )
            }
            if (isFileLoaded && res?.content != null) {
                Text(
                    text = UiText.copy,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = bloom.dim,
                    modifier = Modifier
                        .clip(BloomShape(6.dp))
                        .clickable {
                            copyToClipboard(context, currentPath, res.content)
                            Toast.makeText(context, UiText.file_contents_copied, Toast.LENGTH_SHORT).show()
                        }
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                )
            }
            if (isFileLoaded) {
                rawFileUrl?.let { rawUrl ->
                    Box(
                        modifier = Modifier
                            .size(26.dp)
                            .clip(BloomShape(6.dp))
                            .clickable {
                                onDownload(rawUrl, currentPath.substringAfterLast('/'), tab.shared?.file?.size ?: res?.size ?: -1L)
                                Toast.makeText(context, UiText.added_to_downloads, Toast.LENGTH_SHORT).show()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        BloomArtIcon("download", size = 15.dp, tint = bloom.dim)
                    }
                }
            }
        }
        HorizontalDivider(thickness = 1.dp, color = bloom.rule.copy(alpha = 0.65f))

        ui.truncationNotice?.takeIf { !(isHtml && !sourceMode) }?.let { notice ->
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
            ui.isPdfPath && rawFileUrl != null -> PdfViewerPane(
                pdfUrl = rawFileUrl,
                docKey = fogsong.yoke.data.cache.PdfStudyProtocol.docKey(
                    hostId = workspace?.hostId,
                    scope = tab.shared?.let { "share:${it.target.device}:${it.target.folder.id}" } ?: tab.rootId,
                    path = currentPath,
                ),
                path = currentPath,
                client = client,
                initialPage = effectiveLine,
                onAskPdf = onAskPdf,
                onJumpToMessage = onJumpToMessage,
                modifier = Modifier.fillMaxSize().padding(horizontal = 10.dp),
            )
            ui.isPdfPath && ui.pdfBytes != null -> PdfViewerPane(
                pdfBytes = ui.pdfBytes!!,
                docKey = fogsong.yoke.data.cache.PdfStudyProtocol.docKey(
                    hostId = workspace?.hostId,
                    scope = tab.shared?.let { "share:${it.target.device}:${it.target.folder.id}" } ?: tab.rootId,
                    path = currentPath,
                ),
                path = currentPath,
                initialPage = effectiveLine,
                onAskPdf = onAskPdf,
                onJumpToMessage = onJumpToMessage,
                modifier = Modifier.fillMaxSize().padding(horizontal = 10.dp),
            )
            res?.error != null -> FileReadFailure(
                reason = res.error,
                retry = cachedVm::refresh,
                candidates = res.candidates,
                onSelectCandidate = if (tab.shared == null) {
                    { candidate ->
                        onOpenFileTab(
                            StageTab.File(
                                rootId = tab.rootId,
                                rootName = tab.rootName,
                                path = candidate,
                                isProject = tab.isProject,
                                line = effectiveLine,
                                endLine = effectiveEndLine,
                            ),
                        )
                    }
                } else null,
            )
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
                    embeddedInStage = true,
                )
            }
            res?.isImage == true -> {
                rawFileUrl?.let { rawUrl ->
                    StageImageViewer(
                        alt = currentPath.substringAfterLast('/'),
                        url = rawUrl,
                        imageLoader = imageLoader,
                        onDownloadUrl = { url, name ->
                            onDownload(url, name, tab.shared?.file?.size ?: res.size.takeIf { it > 0 } ?: -1L)
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
            res?.content != null -> {
                if (isHtml && !sourceMode) {
                    val effectiveHtmlPath = res.path.takeIf { it.isNotBlank() } ?: currentPath
                    HtmlFilePreview(
                        content = res.content,
                        truncated = res.truncated,
                        size = tab.shared?.file?.size ?: res.size,
                        rawUrl = rawFileUrl,
                        fetchFullBytes = { url, force ->
                            client.fetchRawBytes(url, maxBytes = MAX_HTML_PREVIEW_BYTES, forceRefresh = force)
                        },
                        onViewSource = { sourceMode = true },
                        onDownload = rawFileUrl?.let { url ->
                            {
                                onDownload(url, currentPath.substringAfterLast('/'), tab.shared?.file?.size ?: res.size.takeIf { it > 0 } ?: -1L)
                                Toast.makeText(context, UiText.added_to_downloads, Toast.LENGTH_SHORT).show()
                            }
                        },
                        reloadTick = ui.reloadTick,
                        currentPath = effectiveHtmlPath,
                        shared = tab.shared != null,
                        loadRelativeAsset = if (tab.shared == null) {
                            { assetPath ->
                                val url = client.rawFileUrl(tab.rootId, assetPath, tab.isProject)
                                if (url != null) {
                                    client.fetchRawBytes(url, maxBytes = MAX_HTML_PREVIEW_ASSET_BYTES).getOrNull()
                                } else null
                            }
                        } else null,
                        onOpenRelativeLink = if (tab.shared == null) {
                            { ref ->
                                if (tab.isProject && !FileTargetResolver.isAbsolutePath(ref.path)) {
                                    onOpenFileTab(
                                        StageTab.File(
                                            rootId = tab.rootId,
                                            rootName = tab.rootName,
                                            path = ref.path,
                                            isProject = true,
                                            line = ref.line,
                                            endLine = ref.endLine,
                                        ),
                                    )
                                } else if (onOpenFileRef != null) {
                                    onOpenFileRef(ref)
                                } else {
                                    onOpenFileTab(
                                        StageTab.File(
                                            rootId = tab.rootId,
                                            rootName = tab.rootName,
                                            path = ref.path,
                                            isProject = tab.isProject,
                                            line = ref.line,
                                            endLine = ref.endLine,
                                        ),
                                    )
                                }
                            }
                        } else null,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else if (isMarkdown && !sourceMode) {
                    Box(
                        Modifier
                            .fillMaxSize()
                            .background(bloom.bg)
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                    ) {
                        CompositionLocalProvider(LocalMarkdownImageResolver provides resolveMarkdownImage) {
                            MarkdownView(
                                markdown = res.content,
                                imageLoader = imageLoader,
                                onOpenFile = { linked ->
                                    if (tab.shared != null) {
                                        val parsed = FileRefMatcher.parseTarget(linked)
                                        val p = parsed.path.replace('\\', '/')
                                        if (!FileTargetResolver.isAbsolutePath(p) && !p.startsWith("~")) {
                                            val local = FileTargetResolver.resolveRelativeLink(
                                                currentPath = currentPath,
                                                rawRef = linked,
                                                shared = true,
                                            )
                                            cachedVm.openPath(local.path)
                                        }
                                        return@MarkdownView
                                    }
                                    val resolved = FileTargetResolver.resolveRelativeLink(
                                        currentPath = currentPath,
                                        rawRef = linked,
                                        isProject = tab.isProject,
                                    )
                                    if (tab.isProject && !FileTargetResolver.isAbsolutePath(resolved.path)) {
                                        onOpenFileTab(
                                            StageTab.File(
                                                rootId = tab.rootId,
                                                rootName = tab.rootName,
                                                path = resolved.path,
                                                isProject = true,
                                                line = resolved.line,
                                                endLine = resolved.endLine,
                                            ),
                                        )
                                    } else if (onOpenFileRef != null) {
                                        onOpenFileRef(resolved)
                                    } else {
                                        onOpenFileTab(
                                            StageTab.File(
                                                rootId = tab.rootId,
                                                rootName = tab.rootName,
                                                path = resolved.path,
                                                isProject = tab.isProject,
                                                line = resolved.line,
                                                endLine = resolved.endLine,
                                            ),
                                        )
                                    }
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
                        targetLine = effectiveLine,
                        targetEndLine = effectiveEndLine,
                        jumpNonce = tab.jumpNonce,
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
    val cached = cache[tab.key] ?: client.peekCachedFileDiff(tab.workspaceId, tab.file, tab.against)?.let { d ->
        StageDiffCacheEntry(text = d.text, truncated = d.truncated, error = null).also { cache[tab.key] = it }
    }

    LaunchedEffect(tab.key, reloadTick) {
        val force = reloadTick > 0
        if (!force && cache.containsKey(tab.key) && client.isCachedFileDiffFresh(tab.workspaceId, tab.file, tab.against)) {
            return@LaunchedEffect
        }
        if (cache[tab.key] == null) loading = true
        val res = client.fetchFileDiff(tab.workspaceId, tab.file, tab.against, forceRefresh = force)
        val prev = cache[tab.key]
        cache[tab.key] = if (res.isFailure && prev?.text != null && !force) {
            prev
        } else {
            StageDiffCacheEntry(
                text = res.getOrNull()?.text,
                truncated = res.getOrNull()?.truncated == true,
                error = res.exceptionOrNull()?.message,
            )
        }
        loading = false
    }

    Column(Modifier.fillMaxSize().navigationBarsPadding()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(bloom.bg)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = tab.file.path,
                fontSize = 11.5.sp,
                fontFamily = FontFamily.Monospace,
                color = bloom.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            tab.file.added?.takeIf { it > 0 }?.let {
                Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            }
            tab.file.removed?.takeIf { it > 0 }?.let {
                Text("−$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            }
            if (tab.file.status != "deleted") {
                Text(
                    text = UiText.label_file,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = bloom.strong,
                    modifier = Modifier
                        .clip(BloomShape(6.dp))
                        .clickable { onOpenSourceFile(tab.file.path) }
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                )
            }
        }
        HorizontalDivider(thickness = 1.dp, color = bloom.rule.copy(alpha = 0.65f))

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
            cached?.error != null -> FileReadFailure(reason = cached.error, retry = { cache.remove(tab.key) })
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
    isVisible: Boolean = true,
    autoTakeoverRemote: Boolean = true,
    onToggleAutoTakeoverRemote: ((Boolean) -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val appContext = LocalContext.current.applicationContext
    val touchCoordinator = LocalStageTouchCoordinator.current
    val surface = remember(centerState.surfaces, tab.hostId, tab.surfaceId) {
        centerState.surfaces.firstOrNull { it.hostId == tab.hostId && it.id == tab.surfaceId }
    }
    val watching = centerState.activeSurfaceHostId == tab.hostId && centerState.activeSurfaceId == tab.surfaceId

    DisposableEffect(touchCoordinator, tab.key, isVisible) {
        val token = Any()
        if (isVisible) touchCoordinator?.acquireTouchLock(tab.key, token)
        onDispose {
            touchCoordinator?.releaseTouchLock(tab.key, token)
        }
    }

    LaunchedEffect(centerState.connected, tab.hostId, tab.surfaceId) {
        if (centerState.connected) {
            client.listSurfaces()
            client.watchSurface(tab.hostId, tab.surfaceId, tier = "server")
        }
    }

    LaunchedEffect(
        centerState.connected,
        watching,
        centerState.surfaceWatchRevision,
        surface?.hostId,
        surface?.id,
        surface?.available,
        surface?.projection,
        surface?.stream,
        lifecycle,
    ) {
        val target = surface ?: return@LaunchedEffect
        if (!centerState.connected || !watching || !target.available ||
            (target.projection != null && target.projection != "active")) {
            return@LaunchedEffect
        }
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            watchRemoteSurface(appContext, client, target)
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
            visible = isVisible,
            autoTakeover = autoTakeoverRemote,
            onToggleAutoTakeover = onToggleAutoTakeoverRemote,
        )
    } else {
        val error = centerState.surfaceError.takeIf { watching }
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (error == null) CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent)
                Text(error ?: UiText.waiting_for_the_first_frame, color = bloom.dim, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}
