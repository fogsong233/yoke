package fogsong.yoke.ui.screens.chat

import fogsong.yoke.ui.screens.chat.components.LocalStepCollapse
import fogsong.yoke.logic.TimelineEngine
import androidx.compose.runtime.CompositionLocalProvider
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.SharedFile
import fogsong.yoke.data.model.SearchTarget
import fogsong.yoke.ui.screens.chat.components.TaskSearchSheet
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.BoundsTransform
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.draw.blur
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.width
import fogsong.yoke.ui.theme.BloomUnrollEase
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import fogsong.yoke.ui.screens.chat.components.PluginStatePlaceholder
import fogsong.yoke.ui.screens.chat.components.PluginWidget
import fogsong.yoke.ui.screens.chat.components.PluginWebView
import fogsong.yoke.data.model.resolveViewTitle
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.mutableIntStateOf
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import fogsong.yoke.ui.screens.chat.components.PluginMessage
import fogsong.yoke.ui.screens.chat.components.PluginApprovals
import fogsong.yoke.ui.screens.chat.components.PluginProbes
import fogsong.yoke.ui.screens.chat.components.PluginTriggers
import fogsong.yoke.ui.screens.chat.components.PluginButton
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import fogsong.yoke.ui.screens.chat.components.HistoryPager
import fogsong.yoke.ui.screens.chat.components.MessageSelection
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.media.ImageLoader
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomSprite
import fogsong.yoke.ui.components.copyToClipboard
import fogsong.yoke.ui.components.resolveBloomPhase
import fogsong.yoke.ui.screens.chat.components.AgentMessageCard
import fogsong.yoke.ui.screens.chat.components.ChatComposer
import fogsong.yoke.ui.screens.chat.components.ManageAgentsSheet
import fogsong.yoke.ui.screens.chat.components.MessageActionSheet
import fogsong.yoke.ui.screens.chat.components.SentMessagesView
import fogsong.yoke.ui.screens.chat.components.SentPortalMath
import fogsong.yoke.ui.screens.chat.components.SentPortalSnapshot
import fogsong.yoke.ui.screens.chat.components.StartEmptyStage
import fogsong.yoke.ui.screens.chat.components.SystemMessageBanner
import fogsong.yoke.ui.screens.chat.components.UpgradeConversationSheet
import fogsong.yoke.ui.screens.chat.components.UserMessageBubble
import fogsong.yoke.ui.screens.chat.components.resolveDisplayName
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.bloomPressScale
import kotlin.math.abs
import kotlin.math.max
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class PendingAttachment(val uri: Uri, val name: String)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class)
@Composable
internal fun ChatScreen(
    state: CenterUiState,
    workspace: WorkspaceInfo?,
    prefs: AppearancePrefs,
    imageLoader: ImageLoader,
    draftText: String,
    highlightTarget: HighlightTarget? = null,
    onClearHighlight: () -> Unit = {},
    onDraftChange: (String) -> Unit,
    onOpenDrawer: () -> Unit,
    onOpenBoard: (String) -> Unit,
    onOpenFiles: (String, String?, Int) -> Unit,
    onOpenPluginView: (String) -> Unit = {},
    onOpenWorkspace: (String) -> Unit = {},
    onOpenSurfaces: () -> Unit = {},
    onNewChat: () -> Unit,
    onNewProject: () -> Unit,
    onLoadOlder: (String, Long) -> Unit,
    onRefreshMessages: (String) -> Unit,
    onLoadMessageDetails: (String, String) -> Unit,
    onLoadSubagentEvents: (String, String, String) -> Unit,
    onCancelSubagent: (String, String, String) -> Unit,
    onSendMessage: suspend (WorkspaceInfo, String, List<PendingAttachment>, JSONObject?, String?) -> Boolean,
    onPluginRequest: (JSONObject) -> Boolean = { false },
    pluginReplies: Flow<JSONObject> = emptyFlow(),
    onForwardMessage: (String, String, String) -> Unit,
    onAddAgent: (wsId: String, name: String, model: String, avatar: String, color: String, effort: String?) -> Unit,
    onRemoveAgent: (wsId: String, agentId: String) -> Unit,
    onClearContext: (wsId: String, agentId: String) -> Unit,
    onGrantSearch: (String, String, List<SearchTarget>) -> Unit,
    onCancelSearch: () -> Unit,
    onRetrySearch: (List<SearchTarget>) -> Unit,
    onOpenShared: (String, SharedFile) -> Unit,
    onExtractImages: (String, String, String) -> Unit,
    onAgentCommand: (String, String, String) -> Unit,
    onRefreshModels: (String) -> Unit,
    onCancelWakeup: (wsId: String, agentId: String) -> Unit,
    onInterrupt: (String, String?) -> Unit,
    onAbort: (String, String?) -> Unit,
    onCancelQueued: (String, String) -> Unit,
    onToggleArchive: (WorkspaceInfo) -> Unit,
    onPromoteTask: (String, String) -> Unit = { _, _ -> },
    onDrawerGesturesBlocked: (Boolean) -> Unit = {},
    onDownloadUrl: (String, String?) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val listState = androidx.compose.runtime.key(workspace?.id) { rememberLazyListState() }
    var composerHeight by remember(workspace?.id) { mutableStateOf(84.dp) }
    val chatViewModel = remember(workspace?.id) { ChatViewModel() }
    val overlay by chatViewModel.uiState.collectAsState()
    val attachments = overlay.pendingAttachments
    val quotedMessage = overlay.quotedMessage
    val actionTarget = overlay.actionTarget
    val showAgentsSheet = overlay.showAgentsSheet
    var initialAgent by remember(workspace?.id) { mutableStateOf<String?>(null) }
    val showSentView = overlay.showSentOverlay
    val pluginState = state.pluginStates[workspace?.id]
    val bindingMode = workspace?.view?.mode
    var showPluginChat by remember(workspace?.id, workspace?.view) { mutableStateOf(bindingMode == "launcher") }
    var pluginReloadTick by remember(workspace?.id) { mutableIntStateOf(0) }
    val standalone = bindingMode == "standalone"
    val viewMode = bindingMode.takeUnless { bindingMode == "launcher" || (!standalone && (showPluginChat || highlightTarget != null)) }
    val fullPage = standalone
    val showConversation = !fullPage && viewMode != "fullscreen"
    val resolvedPluginTitle = workspace?.let { pluginState.resolveViewTitle(it.view?.viewId, it.name) }
    LaunchedEffect(workspace?.id, workspace?.view, state.projectPlugins, state.connected, state.initCount) {
        val w = workspace ?: return@LaunchedEffect
        if (!state.projectPlugins || !state.connected || w.projectLink == null || w.task) return@LaunchedEffect
        while (true) {
            onPluginRequest(JSONObject().put("type", "plugin_state").put("workspaceId", w.id))
            delay(15_000)
        }
    }

    var composerExpanded by remember(workspace?.id) { mutableStateOf(draftText.isNotEmpty()) }
    var filteredAgentId by remember(workspace?.id) { mutableStateOf<String?>(null) }
    var showSearchSheet by remember(workspace?.id) { mutableStateOf(false) }
    if (showSearchSheet && workspace != null && workspace.task) {
        TaskSearchSheet(workspace, state, onGrantSearch, onCancelSearch, onExtractImages, onRetrySearch,
            onOpen = { onOpenShared(workspace.id, it) }, onDismiss = { showSearchSheet = false })
    }
    var showUpgradeSheet by remember(workspace?.id) { mutableStateOf(false) }
    var refreshing by remember(workspace?.id) { mutableStateOf(false) }
    var sending by remember(workspace?.id) { mutableStateOf(false) }
    val sendScope = androidx.compose.runtime.key(workspace?.id) { rememberCoroutineScope() }
    val latestDraft by androidx.compose.runtime.rememberUpdatedState(draftText)
    var holdFeedback by remember { mutableStateOf<String?>(null) }

    // Capture the release point before measuring the destination list.
    var stageWidthPx by remember { mutableFloatStateOf(1080f) }
    var chatBounds by remember { mutableStateOf(Rect.Zero) }
    val visibleUserRects = remember(workspace?.id) { mutableStateMapOf<String, Rect>() }
    var swipeLeftDistancePx by remember { mutableFloatStateOf(0f) }
    var portalSnapshot by remember(workspace?.id) { mutableStateOf<SentPortalSnapshot?>(null) }

    val pullPhase = remember(swipeLeftDistancePx, stageWidthPx) {
        SentPortalMath.pullPhase(swipeLeftDistancePx, stageWidthPx)
    }
    val pullX = remember(swipeLeftDistancePx, stageWidthPx) {
        SentPortalMath.rubberBandPull(swipeLeftDistancePx, stageWidthPx, closing = false)
    }
    val pullFade = remember(pullX, stageWidthPx) {
        SentPortalMath.pullFade(pullX, stageWidthPx, closing = false)
    }
    val minFlickPx = with(density) { 32.dp.toPx() }

    LaunchedEffect(holdFeedback) {
        if (holdFeedback != null) {
            delay(1400L)
            holdFeedback = null
        }
    }

    val imagePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        if (uris.isNotEmpty()) {
            val next = uris.map { uri ->
                val name = resolveDisplayName(context, uri) ?: "image-${System.currentTimeMillis()}.jpg"
                PendingAttachment(uri, name)
            }
            chatViewModel.addAttachments(next)
            composerExpanded = true
        }
    }

    val drawerGesturesBlocked = showSentView || showAgentsSheet || actionTarget != null ||
        showUpgradeSheet || (showSearchSheet && workspace?.task == true)
    val notifyDrawer by androidx.compose.runtime.rememberUpdatedState(onDrawerGesturesBlocked)
    DisposableEffect(drawerGesturesBlocked) {
        notifyDrawer(drawerGesturesBlocked)
        onDispose { if (drawerGesturesBlocked) notifyDrawer(false) }
    }

    val allMessages = workspace?.messages.orEmpty()
    val filteredAgent = remember(workspace?.agents, filteredAgentId) {
        filteredAgentId?.let { id -> workspace?.agents?.firstOrNull { it.id == id } }
    }
    val messages = remember(allMessages, filteredAgentId) {
        if (filteredAgentId == null) allMessages
        else allMessages.filter { it.kind == "user" || it.agentId == filteredAgentId || it.kind == "system" }
    }
    val defaultAgent = workspace?.defaultAgent
    val host = state.hostById(workspace?.hostId)
    val sentMessages = remember(messages) { messages.filter { it.kind == "user" && it.from == null } }

    val highlightMessageId = highlightTarget?.messageFor(workspace?.id)
    var lastRequested by remember(workspace?.id, highlightMessageId) { mutableStateOf<Long?>(null) }
    LaunchedEffect(workspace?.id, highlightMessageId, workspace?.messagesLoaded, workspace?.loadingOlder,
        workspace?.hasMore, allMessages.firstOrNull()?.id, filteredAgentId, state.connected) {
        val target = highlightMessageId ?: return@LaunchedEffect
        if (filteredAgentId != null) {
            filteredAgentId = null
            return@LaunchedEffect
        }
        fun unavailable() {
            holdFeedback = UiText.message_unavailable_in_this_session
            onClearHighlight()
        }
        when (val landing = workspace?.searchLanding(target, lastRequested)) {
            is SearchLanding.Found -> {
                listState.scrollToItem(landing.index)
                delay(2200L)
                onClearHighlight()
            }
            is SearchLanding.Earlier -> {
                if (!state.connected) return@LaunchedEffect unavailable()
                lastRequested = landing.before
                onLoadOlder(requireNotNull(workspace).id, landing.before)
            }
            SearchLanding.Waiting -> {
                delay(30000L)
                unavailable()
            }
            else -> unavailable()
        }
    }

    val isAtBottom by remember(listState) {
        derivedStateOf { listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0 }
    }

    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress && composerExpanded && draftText.isEmpty() && attachments.isEmpty() && quotedMessage == null) {
            composerExpanded = false
        }
    }

    // Reverse layout pins the newest edge through IME, composer and image size changes.
    // Only follow new IDs when already following the bottom, never on edits or prepends.
    var following by remember(listState) { mutableStateOf(true) }
    LaunchedEffect(listState, listState.isScrollInProgress) {
        if (!listState.isScrollInProgress) following = isAtBottom
    }
    LaunchedEffect(listState, messages.lastOrNull()?.id) {
        if (following && prefs.autoScroll && !listState.isScrollInProgress && messages.isNotEmpty() &&
            highlightMessageId == null && !showSentView) listState.scrollToItem(0)
    }

    fun copyMessage(text: String) {
        if (text.isBlank()) return
        copyToClipboard(context, UiText.message, text)
        holdFeedback = UiText.markdown_copied
    }

    fun dispatchSend(deliveryMode: String?) {
        if (workspace == null || sending) return
        val text = draftText.trim()
        val files = attachments
        if (text.isEmpty() && files.isEmpty()) return
        val finalContent = if (filteredAgent != null && !text.startsWith("@") && !text.startsWith("/")) {
            "@${filteredAgent.name} $draftText"
        } else draftText
        val quoteJson = quotedMessage?.let {
            JSONObject()
                .put("messageId", it.id)
                .put("agentId", it.agentId ?: JSONObject.NULL)
                .put("content", it.content)
        }
        sending = true
        sendScope.launch {
            val ok = try {
                onSendMessage(workspace, finalContent, files, quoteJson, deliveryMode)
            } finally {
                sending = false
            }
            if (ok) {
                following = true
                onClearHighlight()
                val unchanged = latestDraft == draftText
                if (unchanged) onDraftChange("")
                chatViewModel.clearAfterSend(files, quotedMessage)
                val remaining = chatViewModel.uiState.value
                if (unchanged && remaining.pendingAttachments.isEmpty() && remaining.quotedMessage == null) {
                    composerExpanded = false
                }
                listState.animateScrollToItem(0)
            }
        }
    }

    var sharedId by remember(workspace?.id) { mutableStateOf<String?>(null) }
    var portalActive by remember(workspace?.id) { mutableStateOf(false) }
    var returning by remember(workspace?.id) { mutableStateOf<String?>(null) }
    val blurRadius by androidx.compose.animation.core.animateDpAsState(
        if (showAgentsSheet) 14.dp else 0.dp, tween(240, easing = BloomEase), label = "session_backdrop")
    SharedTransitionLayout(Modifier.fillMaxSize().blur(blurRadius)) {
        @Composable
        fun bubbleTransition(id: String, destination: Boolean): Modifier {
            if (id != sharedId) return Modifier
            val showDestination = portalActive && returning != id
            return Modifier.sharedElementWithCallerManagedVisibility(
                rememberSharedContentState(workspace?.id to id), visible = destination == showDestination,
                boundsTransform = BoundsTransform { _, _ ->
                    tween(if (returning == id) 310 else 460,
                        easing = androidx.compose.animation.core.CubicBezierEasing(0.18f, 0.74f, 0.25f, 1f))
                },
            )
        }
        @Composable
        fun inputTransition(destination: Boolean): Modifier =
            Modifier.sharedElementWithCallerManagedVisibility(
                rememberSharedContentState("composer" to workspace?.id),
                visible = destination == (portalActive && returning == null),
                boundsTransform = BoundsTransform { _, _ ->
                    tween(if (returning == null) 460 else 310, easing = BloomUnrollEase)
                },
            )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(bloom.bg)
                .statusBarsPadding()
                .onSizeChanged { stageWidthPx = it.width.toFloat().coerceAtLeast(1f) },
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Android Bloom two-row header.
                // Row 1: `menu` + title + `.header-rail` (`view_kanban` Board, `folder_open` Files, `changes` Changes)
                // Row 2: `.agents-chip` + (`conversation-device` OR `GitBar`) + `Upgrade` + `Archive`
                BloomChatHeader(
                    state = state,
                    workspace = workspace,
                    hostLabel = host?.label,
                    hostConnected = state.connected && (host?.connected != false),
                    onOpenDrawer = onOpenDrawer,
                    member = filteredAgent?.name,
                    onOpenAgents = { chatViewModel.setShowAgentsSheet(true) },
                    onOpenBoard = { pid -> onOpenBoard(pid) },
                    onOpenFiles = { wsId -> onOpenFiles(wsId, null, 0) },
                    onOpenChanges = { wsId -> onOpenFiles(wsId, null, 1) },
                    onOpenPluginView = { wsId -> onOpenPluginView(wsId) },
                    onOpenDevices = onOpenSurfaces,
                    onTaskSearch = { showSearchSheet = true },
                    onUpgrade = { showUpgradeSheet = true },
                    onArchive = { workspace?.let(onToggleArchive) },
                    viewMode = viewMode,
                    onViewMode = { showPluginChat = it },
                    pluginTitle = if (fullPage) resolvedPluginTitle else null,
                    onRefreshPlugin = if (workspace != null && viewMode != null) {
                        {
                            pluginReloadTick += 1
                            onPluginRequest(JSONObject().put("type", "plugin_state").put("workspaceId", workspace.id))
                        }
                    } else null,
                )

                if (fullPage) {
                    HorizontalDivider(thickness = 1.dp, color = bloom.rule)
                }

                if (pluginState != null && !fullPage) {
                    val online = state.connected && (host?.connected != false)
                    Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
                        PluginProbes(pluginState, online, onPluginRequest)
                    }
                    if (workspace?.projectLink?.role == "lead") {
                        PluginApprovals(pluginState, online, onPluginRequest)
                        PluginTriggers(pluginState, online, onPluginRequest)
                    }
                }
                if (workspace != null && viewMode != null) {
                    val widget = pluginState?.view
                    val pluginOnline = state.connected && (host?.connected != false) && !workspace.isArchived
                    Surface(
                        color = bloom.pane, shape = BloomShape(if (fullPage) 0.dp else 18.dp),
                        modifier = Modifier.fillMaxWidth().weight(if (viewMode == "split") .75f else 1f),
                    ) {
                        if (widget?.webApp != null) key(workspace.id, widget.id, widget.hash) {
                            PluginWebView(
                                widget = widget,
                                workspaceId = workspace.id,
                                assets = pluginState.webAssets,
                                actionReply = pluginState.actionReply,
                                online = pluginOnline,
                                send = onPluginRequest,
                                sendChat = if (standalone) null else { text, explicit ->
                                    if (explicit) onSendMessage(workspace, text, emptyList(), null, null)
                                    else {
                                        onDraftChange(listOf(latestDraft.trimEnd(), text).filter { it.isNotEmpty() }.joinToString("\n\n"))
                                        showPluginChat = true
                                        composerExpanded = true
                                        true
                                    }
                                },
                                pluginReplies = pluginReplies,
                                reloadSignal = pluginReloadTick,
                                onRetryState = {
                                    onPluginRequest(JSONObject().put("type", "plugin_state").put("workspaceId", workspace.id))
                                },
                                modifier = Modifier.fillMaxSize().navigationBarsPadding(),
                            )
                        } else if (widget == null) {
                            PluginStatePlaceholder(
                                loading = pluginState == null && pluginOnline,
                                message = if (pluginState == null && pluginOnline) UiText.plugin_loading else UiText.plugin_unavailable,
                                onRetry = if (pluginState != null || !pluginOnline) {
                                    { onPluginRequest(JSONObject().put("type", "plugin_state").put("workspaceId", workspace.id)) }
                                } else null,
                                modifier = Modifier.fillMaxSize().navigationBarsPadding(),
                            )
                        } else Column(
                            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp).navigationBarsPadding(),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            key(workspace.id, widget.id, widget.hash) {
                                val chat: @Composable () -> Unit = {
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        for (entry in allMessages.filter { it.kind != "system" && it.content.isNotBlank() }.takeLast(5)) {
                                            val author = workspace.agents.firstOrNull { it.id == entry.agentId }?.name
                                            Text(listOfNotNull(author, entry.content.take(500)).joinToString(" · "),
                                                style = MaterialTheme.typography.bodySmall)
                                        }
                                        PluginButton(UiText.plugin_chat) { showPluginChat = true }
                                    }
                                }
                                PluginWidget(widget, workspace.id, pluginOnline, onPluginRequest, if (standalone) null else chat)
                            }
                        }
                    }
                }

                // Archived workspace banner.
                if (!fullPage && workspace?.isArchived == true) {
                    Surface(
                        shape = BloomShape(16.dp),
                        color = bloom.soft,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            BloomArtIcon("archive", size = 16.dp, tint = bloom.dim)
                            Text(
                                text = UiText.this_session_is_archived_send_a_message,
                                style = MaterialTheme.typography.bodySmall,
                                color = bloom.dim,
                                modifier = Modifier.weight(1f),
                            )
                            Surface(
                                onClick = { onToggleArchive(workspace) },
                                shape = CircleShape,
                                color = bloom.sel,
                            ) {
                                Text(
                                    UiText.restore,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = bloom.selink,
                                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                                )
                            }
                        }
                    }
                }

                // Signature Bloom Arched `--pane` Message Sheet (`28dp` top corners)
                if (workspace == null) {
                    StartEmptyStage(
                        connected = state.connected,
                        onNewChat = onNewChat,
                        onNewProject = onNewProject,
                        onOpenDrawer = onOpenDrawer,
                    )
                } else if (showConversation) {
                    val listBottom = composerHeight + 10.dp
                    Surface(
                        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
                        color = bloom.pane,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth().imePadding()
                            .onGloballyPositioned { chatBounds = it.boundsInRoot() }
                            .pointerInput(workspace.id, sentMessages.size) {
                                awaitEachGesture {
                                    val down = awaitFirstDown(requireUnconsumed = false)
                                    if (sentMessages.isEmpty()) return@awaitEachGesture
                                    val slop = viewConfiguration.touchSlop
                                    var totalDx = 0f
                                    var totalDy = 0f
                                    var lockedLeft = false
                                    var lastX = down.position.x
                                    var lastTime = down.uptimeMillis
                                    var speed = 0f
                                    var tipY = chatBounds.top + down.position.y
                                    try {
                                        while (true) {
                                            val event = awaitPointerEvent()
                                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                            if (!change.pressed) {
                                                if (lockedLeft) {
                                                    val dist = swipeLeftDistancePx
                                                    if (SentPortalMath.committed(dist, stageWidthPx, SentPortalMath.releaseSpeed(speed, lastTime, change.uptimeMillis), minFlickPx)) {
                                                        val visibleRects = visibleUserRects.filterValues { r ->
                                                            r.height > 0f && (chatBounds.height <= 0f || r.overlaps(chatBounds))
                                                        }
                                                        sharedId = SentPortalMath.findAnchorMessageId(
                                                            sentMessages.map { it.id }, visibleRects, tipY)
                                                        portalSnapshot = SentPortalSnapshot(
                                                            fingerY = tipY,
                                                            startPhase = SentPortalMath.pullPhase(dist, stageWidthPx),
                                                            originRects = visibleRects,
                                                            chatBounds = chatBounds,
                                                        )
                                                        chatViewModel.setShowSentOverlay(true)
                                                    }
                                                    swipeLeftDistancePx = 0f
                                                }
                                                break
                                            }
                                            val delta = change.positionChange()
                                            if (!lockedLeft) {
                                                if (change.isConsumed) break
                                                totalDx += delta.x
                                                totalDy += delta.y
                                                if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                                                if (totalDx > slop) break // Leave rightward gestures to the drawer.
                                                if (totalDx < -slop && abs(totalDx) > abs(totalDy) * 1.45f) {
                                                    lockedLeft = true
                                                    change.consume()
                                                    swipeLeftDistancePx = (-totalDx - slop).coerceAtLeast(0f)
                                                    lastX = change.position.x
                                                    lastTime = change.uptimeMillis
                                                    tipY = chatBounds.top + change.position.y
                                                }
                                            } else {
                                                change.consume()
                                                val dt = max(1L, change.uptimeMillis - lastTime).toFloat()
                                                speed = (lastX - change.position.x) / dt / density.density
                                                lastX = change.position.x
                                                lastTime = change.uptimeMillis
                                                tipY = chatBounds.top + change.position.y
                                                swipeLeftDistancePx = (swipeLeftDistancePx - delta.x).coerceAtLeast(0f)
                                            }
                                        }
                                    } finally {
                                        swipeLeftDistancePx = 0f
                                    }
                                }
                            },
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null,
                                    enabled = composerExpanded && draftText.isEmpty() && attachments.isEmpty() && quotedMessage == null,
                                ) { composerExpanded = false },
                        ) {
                            if (!workspace.messagesLoaded && messages.isEmpty()) {
                                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        CircularProgressIndicator(strokeWidth = 2.5.dp, color = bloom.accent)
                                        Spacer(Modifier.height(10.dp))
                                        Text(UiText.syncing_messages, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                                    }
                                }
                            } else {
                                PullToRefreshBox(
                                    isRefreshing = refreshing,
                                    onRefresh = {
                                        if (workspace.hasMore || workspace.loadingOlder) return@PullToRefreshBox
                                        refreshing = true
                                        onRefreshMessages(workspace.id)
                                        scope.launch {
                                            delay(900L)
                                            refreshing = false
                                        }
                                    },
                                    modifier = Modifier.fillMaxSize(),
                                ) {
                                    LazyColumn(
                                        state = listState,
                                        reverseLayout = true,
                                        modifier = Modifier.fillMaxSize(),
                                        contentPadding = PaddingValues(
                                            start = 17.dp,
                                            end = 17.dp,
                                            top = 13.dp,
                                            bottom = listBottom,
                                        ),
                                        verticalArrangement = Arrangement.spacedBy(if (prefs.compactMode) 12.dp else 13.dp, Alignment.Top),
                                    ) {
                                        if (messages.isEmpty()) {
                                            item(key = "empty_chat") {
                                                Box(
                                                    modifier = Modifier.fillMaxWidth().padding(vertical = 84.dp),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Column(
                                                        horizontalAlignment = Alignment.CenterHorizontally,
                                                        verticalArrangement = Arrangement.spacedBy(10.dp),
                                                    ) {
                                                        BloomSprite(
                                                            agentName = defaultAgent?.name ?: "Kisara",
                                                            avatar = defaultAgent?.avatar,
                                                            phase = resolveBloomPhase(defaultAgent),
                                                            size = 54.dp,
                                                        )
                                                        Text(
                                                            text = defaultAgent?.name ?: workspace.name,
                                                            fontSize = 18.sp,
                                                            fontWeight = FontWeight.SemiBold,
                                                            color = bloom.ink,
                                                        )
                                                        if (workspace.agents.isEmpty() && !workspace.task && !workspace.isArchived) {
                                                            fogsong.yoke.ui.components.BloomSelectPill(UiText.add_an_agent_to_get_started, true) {
                                                                chatViewModel.setShowAgentsSheet(true)
                                                            }
                                                        } else Text(
                                                            text = UiText.send_a_message_to_start_working,
                                                            style = MaterialTheme.typography.bodySmall,
                                                            color = bloom.dim,
                                                        )
                                                    }
                                                }
                                            }
                                        }

                                        itemsIndexed(messages.asReversed(), key = { _, it -> it.id }) { reverseIndex, msg ->
                                            val idx = messages.lastIndex - reverseIndex
                                            val isCompact = msg.continuesTurn(messages.getOrNull(idx - 1))
                                            if (idx > 0 && !isCompact && !prefs.compactMode) Spacer(Modifier.height(13.dp))
                                            MessageSelection(
                                                onQuote = { selected ->
                                                    chatViewModel.setQuotedMessage(msg.copy(content = selected))
                                                    composerExpanded = true
                                                },
                                                onCopyAll = { copyMessage(msg.content) },
                                            ) {
                                                when (msg.kind) {
                                                    "user" -> {
                                                        DisposableEffect(msg.id) {
                                                            onDispose { visibleUserRects.remove(msg.id) }
                                                        }
                                                        val morphCorner = lerp(7.dp, 24.dp, if (returning == null) portalSnapshot?.startPhase ?: pullPhase else 0f)
                                                        UserMessageBubble(
                                                            message = msg,
                                                            agents = workspace.agents,
                                                            imageLoader = imageLoader,
                                                            bubbleModifier = if (msg.from == null) bubbleTransition(msg.id, false) else Modifier,
                                                            bottomEndRadius = morphCorner,
                                                            authorAlpha = 1f - pullPhase,
                                                            highlight = msg.id == highlightMessageId,
                                                            onBubbleBounds = { rect -> visibleUserRects[msg.id] = rect },
                                                            onCancelQueued = { onCancelQueued(workspace.id, msg.id) },
                                                            onOpenFile = { path -> onOpenFiles(workspace.id, path, 0) },
                                                            onOpenWorkspace = onOpenWorkspace,
                                                            onDownloadUrl = onDownloadUrl,
                                                            onCopied = { label -> holdFeedback = label },

                                                            onMessageActions = { chatViewModel.setActionTarget(msg) },
                                                        )
                                                    }
                                                    "system" -> Box(
                                                        modifier = Modifier.graphicsLayer {
                                                            translationX = -pullX
                                                            alpha = pullFade
                                                        },
                                                    ) {
                                                        if (msg.widget != null || msg.id.startsWith("plugin:") || msg.id.startsWith("plugin-preview:")) {
                                                            PluginMessage(msg, workspace.id, state.connected, onPluginRequest) {
                                                                chatViewModel.setQuotedMessage(msg)
                                                                composerExpanded = true
                                                            }
                                                        } else SystemMessageBanner(
                                                            message = msg,
                                                            onOpenFile = { path -> onOpenFiles(workspace.id, path, 0) },
                                                        )
                                                    }
                                                    else -> {
                                                        Box(
                                                            modifier = Modifier.graphicsLayer {
                                                                translationX = -pullX
                                                                alpha = pullFade
                                                            },
                                                        ) {
                                                            val anchor: (Int, Int, Int) -> Unit = { top, height, collapsed ->
                                                                listState.layoutInfo.visibleItemsInfo.firstOrNull { it.key == msg.id }?.let { item ->
                                                                    listState.requestScrollToItem(item.index, TimelineEngine.collapsedOffset(
                                                                        item.offset, top - chatBounds.top.toInt(), height, collapsed))
                                                                }
                                                            }
                                                            CompositionLocalProvider(LocalStepCollapse provides anchor) {
                                                                AgentMessageCard(
                                                                    message = msg,
                                                                    agent = workspace.agents.firstOrNull { it.id == msg.agentId } ?: defaultAgent,
                                                                    compact = isCompact,
                                                                    imageLoader = imageLoader,
                                                                    workspaceNameOf = { id ->
                                                                        state.workspaceById(id)?.name ?: state.projectById(id)?.name
                                                                    },
                                                                    highlight = msg.id == highlightMessageId,
                                                                    onOpenFile = { path -> onOpenFiles(workspace.id, path, 0) },
                                                                    onOpenWorkspace = onOpenWorkspace,
                                                                    onOpenAgent = { id -> initialAgent = id; chatViewModel.setShowAgentsSheet(true) },
                                                                    onDownloadUrl = onDownloadUrl,
                                                                    onLoadDetails = { onLoadMessageDetails(workspace.id, msg.id) },
                                                                    onLoadSubagent = { taskId -> onLoadSubagentEvents(workspace.id, msg.id, taskId) },
                                                                    onCancelSubagent = { taskId -> (msg.agentId ?: defaultAgent?.id)?.let { onCancelSubagent(workspace.id, it, taskId) } },
                                                                    onCopied = { label -> holdFeedback = label },
                                                                    onQuote = {
                                                                        chatViewModel.setQuotedMessage(msg)
                                                                        composerExpanded = true
                                                                    },

                                                                    onMessageActions = { chatViewModel.setActionTarget(msg) },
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

                            HistoryPager(listState, allMessages.firstOrNull()?.timestamp, true,
                                workspace.loadingOlder, state.connected, workspace.hasMore && !showSentView &&
                                    highlightMessageId == null && !showAgentsSheet,
                                Modifier.align(Alignment.TopCenter).padding(top = 6.dp)) {
                                allMessages.firstOrNull()?.let { onLoadOlder(workspace.id, it.timestamp) }
                            }

                            // Scroll-to-bottom circular button
                            androidx.compose.animation.AnimatedVisibility(
                                visible = !isAtBottom && messages.isNotEmpty(),
                                enter = scaleIn(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                                exit = scaleOut(tween(180)) + fadeOut(tween(140)),
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(end = 20.dp, bottom = listBottom),
                            ) {
                                Surface(
                                    onClick = {
                                        scope.launch {
                                            listState.scrollToItem(0)
                                        }
                                    },
                                    shape = CircleShape,
                                    color = bloom.pane,
                                    shadowElevation = 4.dp,
                                    modifier = Modifier.size(40.dp),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        BloomArtIcon("expand_more", size = 18.dp, tint = bloom.dim)
                                    }
                                }
                            }

                            // Bloom Floating Toast Pill
                            androidx.compose.animation.AnimatedVisibility(
                                visible = holdFeedback != null,
                                enter = scaleIn(tween(300, easing = BloomEase), initialScale = 0.65f) + fadeIn(tween(160)),
                                exit = scaleOut(tween(160), targetScale = 0.8f) + fadeOut(tween(140)),
                                modifier = Modifier.align(Alignment.TopCenter).padding(top = 14.dp),
                            ) {
                                Surface(
                                    shape = CircleShape,
                                    color = bloom.ink,
                                    contentColor = bloom.pane,
                                    shadowElevation = 4.dp,
                                ) {
                                    Text(
                                        text = holdFeedback.orEmpty(),
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 7.dp),
                                    )
                                }
                            }

                            // Floating Bloom Idle FAB (long-press refreshes!) <-> Expanding `28dp` Composer Capsule
                            ChatComposer(
                                workspace = workspace,
                                state = state,
                                inputTransition = inputTransition(false),
                                draft = draftText,
                                attachments = attachments,
                                quotedMessage = quotedMessage,
                                memberAgent = filteredAgent,
                                sending = sending,
                                expanded = composerExpanded,
                                onExpandedChange = { composerExpanded = it },
                                onRefreshFab = {
                                    onRefreshMessages(workspace.id)
                                    holdFeedback = UiText.refreshing_session
                                },
                                onDraftChange = onDraftChange,
                                onClearQuote = { chatViewModel.setQuotedMessage(null) },
                                onPickImages = { imagePicker.launch(arrayOf("image/*")) },
                                onRemoveAttachment = { chatViewModel.removeAttachment(it) },
                                onSend = { dispatchSend(null) },
                                onSteer = { dispatchSend("steer") },
                                onQueue = { dispatchSend("queue") },
                                onStop = { agentId -> onInterrupt(workspace.id, agentId) },
                                modifier = Modifier.align(Alignment.BottomCenter).onSizeChanged {
                                    composerHeight = with(density) { it.height.toDp() }
                                },
                            )
                        }
                    }
                }
            }

            // Shared message transition to "任意门" Sent View (`SentMessages.tsx` + `landing.ts`)
            if (showSentView && workspace != null && !fullPage) {
                SentMessagesView(
                    workspaceName = workspace.name,
                    memberName = filteredAgent?.name,
                    sentMessages = sentMessages,
                    cursor = allMessages.firstOrNull()?.timestamp,
                    hasMore = workspace.hasMore,
                    loadingOlder = workspace.loadingOlder,
                    connected = state.connected,
                    portal = portalSnapshot,
                    onReady = { portalActive = true },
                    onLanded = { if (returning == null) sharedId = null },
                    transition = { bubbleTransition(it, true) },
                    inputTransition = inputTransition(true),
                    imageLoader = imageLoader,
                    agents = workspace.agents,
                    onLoadEarlier = {
                        allMessages.firstOrNull()?.timestamp?.let { onLoadOlder(workspace.id, it) }
                    },
                    onRefresh = {
                        onRefreshMessages(workspace.id)
                        holdFeedback = UiText.refreshing_messages
                    },
                    onAlignChatForJump = { msgId, anchorScreenY ->
                        val idx = messages.indexOfFirst { it.id == msgId }
                        if (idx >= 0) {
                            val targetItem = messages.lastIndex - idx
                            listState.scrollToItem(targetItem)
                            repeat(2) {
                                withFrameNanos {}
                                visibleUserRects[msgId]?.let { listState.scrollBy(anchorScreenY - it.top) }
                            }
                            withFrameNanos {}
                            if (visibleUserRects[msgId]?.overlaps(chatBounds) == true) {
                                sharedId = msgId
                                withFrameNanos {}
                                returning = msgId
                            }
                        }
                    },
                    onDismiss = {
                        sharedId = null
                        portalActive = false
                        returning = null
                        chatViewModel.setShowSentOverlay(false)
                        portalSnapshot = null
                    },
                )
            }
        }

    }

    actionTarget?.let { target ->
        MessageActionSheet(
            message = target,
            agents = workspace?.agents.orEmpty(),
            onCopy = {
                copyMessage(target.content)
            },
            onQuote = {
                chatViewModel.setQuotedMessage(target)
                composerExpanded = true
            },
            onForward = { targetAgentId ->
                workspace?.let { ws ->
                    onForwardMessage(ws.id, target.id, targetAgentId)
                    holdFeedback = UiText.forwarded_to_agent
                }
            },
            onDismiss = { chatViewModel.setActionTarget(null) },
        )
    }

    if (showAgentsSheet && workspace != null && !fullPage) {
        ManageAgentsSheet(
            workspace = workspace,
            state = state,
            filteredAgentId = initialAgent ?: filteredAgentId,
            onFilterAgent = { filteredAgentId = it },
            onMessageAgent = { ag ->
                if (!draftText.startsWith("@${ag.name} ")) {
                    onDraftChange("@${ag.name} $draftText")
                }
                composerExpanded = true
            },
            onAddAgent = { name, model, avatar, color, effort ->
                onAddAgent(workspace.id, name, model, avatar, color, effort)
            },
            onRemoveAgent = { agentId -> onRemoveAgent(workspace.id, agentId) },
            onClearContext = { agentId -> onClearContext(workspace.id, agentId) },
            onCommand = { agentId, command -> onAgentCommand(workspace.id, agentId, command) },
            onRefresh = { onRefreshModels(workspace.hostId) },
            onCancelTask = { agentId, taskId -> onCancelSubagent(workspace.id, agentId, taskId) },
            onStopAll = { onAbort(workspace.id, null) },
            onInterruptAll = { onInterrupt(workspace.id, null) },
            onCancelWakeup = { agentId -> onCancelWakeup(workspace.id, agentId) },
            onDismiss = { initialAgent = null; chatViewModel.setShowAgentsSheet(false) },
        )
    }

    if (showUpgradeSheet && workspace != null) {
        UpgradeConversationSheet(
            currentName = workspace.name,
            onUpgrade = { name ->
                onPromoteTask(workspace.id, name)
                holdFeedback = UiText.project_upgrade_requested
            },
            onDismiss = { showUpgradeSheet = false },
        )
    }
}

/**
 * Android Bloom conversation header.
 * Row 1 (`.panel-header-top`): `menu` + title (`name · project`) + `.header-rail` (`view_kanban`, `folder_open`, `changes`)
 * Row 2 (`.workspace-info-bar`): `.agents-chip` + (`conversation-device` OR `GitBar`) + `Upgrade` + `Archive`
 */
@Composable
private fun BloomChatHeader(
    state: CenterUiState,
    workspace: WorkspaceInfo?,
    hostLabel: String?,
    hostConnected: Boolean,
    onOpenDrawer: () -> Unit,
    member: String?,
    onOpenAgents: () -> Unit,
    onOpenBoard: (String) -> Unit,
    onOpenFiles: (String) -> Unit,
    onOpenChanges: (String) -> Unit,
    onOpenPluginView: (String) -> Unit,
    onOpenDevices: () -> Unit,
    onTaskSearch: () -> Unit,
    onUpgrade: () -> Unit,
    onArchive: () -> Unit,
    viewMode: String?,
    onViewMode: (Boolean) -> Unit,
    pluginTitle: String? = null,
    onRefreshPlugin: (() -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val fullPage = viewMode == "standalone"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(bloom.bg)
            .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 5.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        // Row 1: Menu + Title + `.header-rail` (Board / Files / Changes — exact Web Bloom position!)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val menuInteraction = remember { MutableInteractionSource() }
            Surface(
                onClick = onOpenDrawer,
                interactionSource = menuInteraction,
                shape = CircleShape,
                color = bloom.bg,
                modifier = Modifier.size(40.dp).bloomPressScale(menuInteraction, 0.90f)
                    .semantics { contentDescription = UiText.plugin_open_workspaces },
            ) {
                Box(contentAlignment = Alignment.Center) {
                    BloomArtIcon("menu", size = 25.dp, tint = bloom.ink)
                }
            }

            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = pluginTitle ?: workspace?.name ?: "Yoke",
                    fontSize = 19.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = (-0.35).sp,
                    color = bloom.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }

            if (fullPage && onRefreshPlugin != null) {
                Surface(
                    onClick = onRefreshPlugin,
                    enabled = hostConnected && workspace?.isArchived != true,
                    shape = CircleShape,
                    color = bloom.soft,
                    modifier = Modifier
                        .size(36.dp)
                        .semantics { contentDescription = UiText.plugin_reload },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        BloomArtIcon(
                            "refresh",
                            size = 18.dp,
                            tint = if (hostConnected && workspace?.isArchived != true) bloom.ink else bloom.mute,
                        )
                    }
                }
            }

            if (workspace?.view?.mode == "fullscreen" || workspace?.view?.mode == "split") {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    PluginButton(UiText.plugin_view, selected = viewMode != null) { onViewMode(false) }
                    PluginButton(UiText.plugin_chat, selected = viewMode == null) { onViewMode(true) }
                }
            }
            // Exact '.header-rail' `--pane` pill RIGHT ON ROW 1!
            if (workspace != null && viewMode == null) {
                val hasBoard = workspace.projectLink?.projectId != null
                val hasRepoPanels = !workspace.task
                val searchable = workspace.task && !workspace.isArchived && workspace.agents.isNotEmpty() &&
                    (hostConnected || state.taskSearch != null)
                if (hasBoard || hasRepoPanels || searchable) {
                    Surface(
                        shape = BloomShape(16.dp),
                        color = bloom.pane,
                        modifier = Modifier.height(34.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(horizontal = 3.dp),
                        ) {
                            if (searchable) {
                                IconButton(onClick = onTaskSearch, modifier = Modifier.size(34.dp)) {
                                    BloomArtIcon("search", size = 19.dp,
                                        tint = if (state.taskSearch != null) bloom.accent else bloom.dim)
                                }
                            }
                            workspace.projectLink?.projectId?.let { pid ->
                                IconButton(
                                    onClick = { onOpenBoard(pid) },
                                    modifier = Modifier.size(34.dp),
                                ) {
                                    BloomArtIcon("view_kanban", size = 20.dp, tint = bloom.strong)
                                }
                            }
                            if (hasRepoPanels) {
                                IconButton(
                                    onClick = { onOpenFiles(workspace.id) },
                                    modifier = Modifier.size(34.dp),
                                ) {
                                    BloomArtIcon("folder_open", size = 20.dp, tint = bloom.strong)
                                }
                                IconButton(
                                    onClick = { onOpenChanges(workspace.id) },
                                    modifier = Modifier.size(34.dp),
                                ) {
                                    BloomArtIcon("changes", size = 20.dp, tint = bloom.strong)
                                }
                            }
                            if (workspace.view?.mode == "launcher") {
                                IconButton(
                                    onClick = { onOpenPluginView(workspace.id) },
                                    modifier = Modifier.size(34.dp).semantics { contentDescription = UiText.plugin_open_view },
                                ) {
                                    BloomArtIcon("view_quilt", size = 20.dp, tint = bloom.strong)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Row 2 (`.workspace-info-bar`): `.agents-chip` + (`conversation-device` | `GitBar`) + `Upgrade` + `Archive`
        if (workspace != null && !fullPage && viewMode != "fullscreen") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // `.agents-chip` `--pane` pill with live BloomSprites
                val agentsInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onOpenAgents,
                    interactionSource = agentsInteraction,
                    shape = BloomShape(16.dp),
                    color = bloom.pane,
                    modifier = Modifier.widthIn(min = 42.dp, max = if (workspace.additionalAgents() > 0) 157.dp else if (workspace.git != null) 132.dp else 145.dp).height(32.dp).bloomPressScale(agentsInteraction, 0.94f),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        val sprites = workspace.presenceAgents()
                        if (sprites.isNotEmpty()) Box(Modifier.width((18 + 10 * (sprites.size - 1)).dp)) {
                            for (index in sprites.indices.reversed()) {
                                val ag = sprites[index]
                                Box(Modifier.offset(x = (index * 10).dp)) {
                                    BloomSprite(agentName = ag.name, avatar = ag.avatar,
                                        phase = workspace.livePhase(ag), size = 18.dp)
                                }
                            }
                        }
                        if (workspace.additionalAgents() > 0) {
                            Text("+" + workspace.additionalAgents(), fontSize = 11.sp, color = bloom.dim,
                                fontWeight = FontWeight.SemiBold, maxLines = 1)
                        }
                        val labels = workspace.presenceLabels(member, state.connected)
                        var page by remember(labels) { mutableStateOf(0) }
                        LaunchedEffect(labels) {
                            while (labels.size > 1) {
                                delay(2600)
                                page = (page + 1) % labels.size
                            }
                        }
                        AnimatedContent(labels[page], modifier = Modifier.weight(1f, fill = false), transitionSpec = {
                            (slideInVertically(tween(310, easing = BloomUnrollEase)) { it } + fadeIn()) togetherWith
                                (slideOutVertically(tween(310, easing = BloomUnrollEase)) { -it } + fadeOut())
                        }, label = "agent_status") { label ->
                            Text(label, fontSize = 12.sp, fontWeight = FontWeight.Medium,
                                color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }

                // Temporary conversation -> `.conversation-device` pill (`Art.tsx#devices`); else `GitBar`
                if (workspace.task) {
                    Surface(
                        onClick = onOpenDevices,
                        shape = BloomShape(16.dp),
                        color = bloom.pane,
                        modifier = Modifier.widthIn(max = 115.dp).height(32.dp),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            BloomArtIcon("devices", size = 15.dp, tint = if (hostConnected) bloom.dim else bloom.error)
                            Text(
                                text = (hostLabel ?: workspace.hostId) + if (!hostConnected) UiText.offline_label else "",
                                fontSize = 11.5.sp,
                                color = if (hostConnected) bloom.dim else bloom.error,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                } else {
                    Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                        verticalAlignment = Alignment.CenterVertically) {
                    workspace.git?.branch?.let { branch ->
                        Canvas(Modifier.size(14.dp)) {
                            val unit = size.minDimension / 16f
                            val stroke = Stroke(1.6f * unit)
                            listOf(Offset(4f, 3f), Offset(4f, 13f), Offset(12f, 4f)).forEach {
                                drawCircle(bloom.dim, 2 * unit, it * unit, style = stroke)
                            }
                            withTransform({
                                scale(unit, unit, Offset.Zero)
                            }) {
                                drawPath(fogsong.yoke.ui.components.BloomArtPaths.path("M4 5v6M12 6c0 4-8 1-8 5"),
                                    bloom.dim, style = Stroke(1.6f))
                            }
                        }
                        val g = workspace.git
                        Text(branch, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, color = bloom.dim,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (g.dirty > 0) Text("●"+g.dirty, fontSize = 12.sp, color = bloom.dim)
                        for ((number, up) in listOf(g.ahead to true, g.behind to false)) {
                            if (number <= 0) continue
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Canvas(Modifier.size(14.dp)) {
                                    val u = size.width / 14f
                                    val tip = Offset(7f, if (up) 2f else 12f) * u
                                    val y = if (up) 6f else 8f
                                    for (end in listOf(Offset(7f, if (up) 12f else 2f), Offset(3f, y), Offset(11f, y))) {
                                        drawLine(bloom.dim, tip, end * u, 2f * u, androidx.compose.ui.graphics.StrokeCap.Round)
                                    }
                                }
                                Text(number.toString(), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = bloom.dim)
                            }
                        }
                    }
                    }
                    workspace.pr?.let { pr ->
                        val handler = LocalUriHandler.current
                        val status = if (pr.draft && pr.state == "open") "draft" else pr.state
                        Surface(
                            onClick = { handler.openUri(pr.url) },
                            enabled = pr.url.startsWith("https://") || pr.url.startsWith("http://"),
                            shape = CircleShape, color = bloom.pane,
                        ) {
                            Text("#${pr.number} $status", fontSize = 11.sp, color = bloom.dim,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 5.dp))
                        }
                    }
                }

                if (workspace.task) Spacer(Modifier.weight(1f))

                val link = workspace.projectLink
                // Upgrade standalone conversation -> Project (`promote_task`)
                if (workspace.task && link == null && !workspace.isArchived) {
                    Surface(
                        onClick = onUpgrade,
                        shape = CircleShape,
                        color = bloom.soft,
                        modifier = Modifier.height(28.dp),
                    ) {
                        Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                            Text(UiText.upgrade, fontSize = 11.sp, fontWeight = FontWeight.Medium, color = bloom.dim)
                        }
                    }
                }

                // Archive ghost button (non-lead, non-archived, idle)
                val canArchive = link?.role != "lead" && !workspace.isArchived && !workspace.isBusy
                if (canArchive) {
                    Surface(
                        onClick = onArchive,
                        shape = CircleShape,
                        color = bloom.soft,
                        modifier = Modifier.height(28.dp),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            BloomArtIcon("archive", size = 14.dp, tint = bloom.dim)
                        }
                    }
                }
            }
        }
    }
}
