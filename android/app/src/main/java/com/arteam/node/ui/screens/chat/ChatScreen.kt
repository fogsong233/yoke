package com.arteam.node.ui.screens.chat

import com.arteam.node.data.model.SharedFile
import com.arteam.node.data.model.SearchTarget
import com.arteam.node.ui.screens.chat.components.TaskSearchSheet
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalUriHandler
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.BoundsTransform
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.ui.draw.blur
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import com.arteam.node.ui.theme.BloomShape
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
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomArtIcon
import com.arteam.node.ui.components.BloomSprite
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.components.resolveBloomPhase
import com.arteam.node.ui.screens.chat.components.AgentMessageCard
import com.arteam.node.ui.screens.chat.components.ChatComposer
import com.arteam.node.ui.screens.chat.components.ManageAgentsSheet
import com.arteam.node.ui.screens.chat.components.MessageActionSheet
import com.arteam.node.ui.screens.chat.components.SentMessagesView
import com.arteam.node.ui.screens.chat.components.SentPortalMath
import com.arteam.node.ui.screens.chat.components.SentPortalSnapshot
import com.arteam.node.ui.screens.chat.components.StartEmptyStage
import com.arteam.node.ui.screens.chat.components.SystemMessageBanner
import com.arteam.node.ui.screens.chat.components.UpgradeConversationSheet
import com.arteam.node.ui.screens.chat.components.UserMessageBubble
import com.arteam.node.ui.screens.chat.components.resolveDisplayName
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale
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
    onSetReporting: (String, Boolean) -> Unit = { _, _ -> },
    onPromoteTask: (String, String) -> Unit = { _, _ -> },
    onDrawerGesturesBlocked: (Boolean) -> Unit = {},
    onDownloadUrl: (String, String?) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val chatViewModel = remember(workspace?.id) { ChatViewModel() }
    val overlay by chatViewModel.uiState.collectAsState()
    val attachments = overlay.pendingAttachments
    val quotedMessage = overlay.quotedMessage
    val actionTarget = overlay.actionTarget
    val showAgentsSheet = overlay.showAgentsSheet
    var initialAgent by remember(workspace?.id) { mutableStateOf<String?>(null) }
    val showSentView = overlay.showSentOverlay

    var composerExpanded by remember(workspace?.id) { mutableStateOf(draftText.isNotEmpty()) }
    var filteredAgentId by remember(workspace?.id) { mutableStateOf<String?>(null) }
    var showSearchSheet by remember(workspace?.id) { mutableStateOf(false) }
    if (showSearchSheet && workspace != null && workspace.task) {
        TaskSearchSheet(workspace, state, onGrantSearch, onCancelSearch, onExtractImages, onRetrySearch,
            onOpen = { onOpenShared(workspace.id, it) }, onDismiss = { showSearchSheet = false })
    }
    var showUpgradeSheet by remember(workspace?.id) { mutableStateOf(false) }
    var refreshing by remember(workspace?.id) { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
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
            holdFeedback = "Message unavailable in this session"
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

    val isAtBottom by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf true
            isNearChatEnd(last.index, info.totalItemsCount, last.offset + last.size,
                info.viewportEndOffset - info.afterContentPadding, with(density) { 40.dp.roundToPx() })
        }
    }

    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress && composerExpanded && draftText.isEmpty() && attachments.isEmpty() && quotedMessage == null) {
            composerExpanded = false
        }
    }

    LaunchedEffect(workspace?.id, messages.size, messages.lastOrNull()?.content?.length) {
        if (workspace != null && messages.isNotEmpty() && highlightMessageId == null && prefs.autoScroll && isAtBottom && !showSentView) {
            // The final agent reply can be many viewports tall. Follow its end, never its start.
            if (!listState.isScrollInProgress) {
                val lastIndex = messages.lastIndex + if (workspace.hasMore) 1 else 0
                if (listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index != lastIndex) {
                    listState.scrollToItem(lastIndex)
                }
                listState.scrollBy((listState.layoutInfo.visibleItemsInfo.lastOrNull()?.size ?: 0).toFloat() + listState.layoutInfo.afterContentPadding)
            }
        }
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
                .put("content", it.content.take(1200))
        }
        sending = true
        scope.launch {
            val ok = onSendMessage(workspace, finalContent, files, quoteJson, deliveryMode)
            sending = false
            if (ok) {
                onDraftChange("")
                chatViewModel.clearAfterSend()
                composerExpanded = false
            }
        }
    }

    var portalActive by remember(workspace?.id) { mutableStateOf(false) }
    var returning by remember(workspace?.id) { mutableStateOf<String?>(null) }
    val blurRadius by androidx.compose.animation.core.animateDpAsState(
        if (showAgentsSheet) 14.dp else 0.dp, tween(240, easing = BloomEase), label = "session_backdrop")
    SharedTransitionLayout(Modifier.fillMaxSize().blur(blurRadius)) {
        @Composable
        fun bubbleTransition(id: String, destination: Boolean): Modifier {
            val showDestination = portalActive && returning != id
            return Modifier.sharedElementWithCallerManagedVisibility(
                rememberSharedContentState(workspace?.id to id), visible = destination == showDestination,
                boundsTransform = BoundsTransform { _, _ ->
                    tween(if (returning == id) 310 else 460,
                        easing = androidx.compose.animation.core.CubicBezierEasing(0.18f, 0.74f, 0.25f, 1f))
                },
            )
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(bloom.bg)
                .onSizeChanged { stageWidthPx = it.width.toFloat().coerceAtLeast(1f) },
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Exact Web Bloom Two-Row Header:
                // Row 1: `menu` + title + `.header-rail` (`view_kanban` Board, `folder_open` Files, `changes` Changes)
                // Row 2: `.agents-chip` + (`conversation-device` OR `GitBar`) + `ReportSwitch` + `Upgrade` + `Archive`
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
                    onOpenDevices = onOpenSurfaces,
                    onTaskSearch = { showSearchSheet = true },
                    onToggleReporting = { reports -> workspace?.let { onSetReporting(it.id, reports) } },
                    onUpgrade = { showUpgradeSheet = true },
                    onArchive = { workspace?.let(onToggleArchive) },
                )

                // Archived workspace banner (`WorkspaceUI.tsx:1196`)
                if (workspace?.isArchived == true) {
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
                                text = "此会话已归档，发送消息即可恢复。",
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
                                    "恢复",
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
                } else {
                    val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
                    Surface(
                        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
                        color = bloom.pane,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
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
                                        Text("正在同步会话消息…", style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                                    }
                                }
                            } else {
                                PullToRefreshBox(
                                    isRefreshing = refreshing,
                                    onRefresh = {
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
                                        modifier = Modifier.fillMaxSize(),
                                        contentPadding = PaddingValues(
                                            start = 17.dp,
                                            end = 17.dp,
                                            top = 13.dp,
                                            bottom = navBottom + if (composerExpanded || draftText.isNotEmpty()) 112.dp else 94.dp,
                                        ),
                                        verticalArrangement = Arrangement.spacedBy(if (prefs.compactMode) 12.dp else 13.dp),
                                    ) {
                                        if (workspace.hasMore) {
                                            item(key = "load_more") {
                                                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                                    Surface(
                                                        onClick = {
                                                            allMessages.firstOrNull()?.timestamp?.let { onLoadOlder(workspace.id, it) }
                                                        },
                                                        shape = CircleShape,
                                                        color = bloom.soft,
                                                    ) {
                                                        Text(
                                                            "Load earlier messages",
                                                            style = MaterialTheme.typography.labelMedium,
                                                            color = bloom.dim,
                                                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                                                        )
                                                    }
                                                }
                                            }
                                        }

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
                                                            com.arteam.node.ui.components.BloomSelectPill("Add an agent to get started", true) {
                                                                chatViewModel.setShowAgentsSheet(true)
                                                            }
                                                        } else Text(
                                                            text = "Send a message to start working.",
                                                            style = MaterialTheme.typography.bodySmall,
                                                            color = bloom.dim,
                                                        )
                                                    }
                                                }
                                            }
                                        }

                                        itemsIndexed(messages, key = { _, it -> it.id }) { idx, msg ->
                                            val isCompact = msg.continuesTurn(messages.getOrNull(idx - 1))
                                            if (idx > 0 && !isCompact && !prefs.compactMode) Spacer(Modifier.height(13.dp))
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
                                                        onLongPressActions = { chatViewModel.setActionTarget(msg) },
                                                    )
                                                }
                                                "system" -> Box(
                                                    modifier = Modifier.graphicsLayer {
                                                        translationX = -pullX
                                                        alpha = pullFade
                                                    },
                                                ) {
                                                    SystemMessageBanner(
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
                                                            onLongPressActions = { chatViewModel.setActionTarget(msg) },
                                                        )
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // Scroll-to-bottom circular button
                            androidx.compose.animation.AnimatedVisibility(
                                visible = !isAtBottom && messages.isNotEmpty(),
                                enter = scaleIn(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                                exit = scaleOut(tween(180)) + fadeOut(tween(140)),
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .navigationBarsPadding()
                                    .imePadding()
                                    .padding(end = 20.dp, bottom = if (composerExpanded || draftText.isNotEmpty()) 94.dp else 82.dp),
                            ) {
                                Surface(
                                    onClick = {
                                        scope.launch {
                                            listState.scrollToItem(messages.lastIndex + if (workspace.hasMore) 1 else 0)
                                            listState.scrollBy((listState.layoutInfo.visibleItemsInfo.lastOrNull()?.size ?: 0).toFloat() + listState.layoutInfo.afterContentPadding)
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
                                draft = draftText,
                                attachments = attachments,
                                quotedMessage = quotedMessage,
                                memberAgent = filteredAgent,
                                sending = sending,
                                expanded = composerExpanded,
                                onExpandedChange = { composerExpanded = it },
                                onRefreshFab = {
                                    onRefreshMessages(workspace.id)
                                    holdFeedback = "正在刷新会话…"
                                },
                                onDraftChange = onDraftChange,
                                onClearQuote = { chatViewModel.setQuotedMessage(null) },
                                onPickImages = { imagePicker.launch(arrayOf("image/*")) },
                                onRemoveAttachment = { chatViewModel.removeAttachment(it) },
                                onSend = { dispatchSend(null) },
                                onSteer = { dispatchSend("steer") },
                                onQueue = { dispatchSend("queue") },
                                onStop = { agentId -> onInterrupt(workspace.id, agentId) },
                                modifier = Modifier.align(Alignment.BottomCenter),
                            )
                        }
                    }
                }
            }

            // Shared message transition to "任意门" Sent View (`SentMessages.tsx` + `landing.ts`)
            if (showSentView && workspace != null) {
                SentMessagesView(
                    workspaceName = workspace.name,
                    memberName = filteredAgent?.name,
                    sentMessages = sentMessages,
                    hasMore = workspace.hasMore,
                    loadingOlder = workspace.loadingOlder,
                    connected = state.connected,
                    portal = portalSnapshot,
                    onReady = { portalActive = true },
                    transition = { bubbleTransition(it, true) },
                    imageLoader = imageLoader,
                    agents = workspace.agents,
                    onLoadEarlier = {
                        allMessages.firstOrNull()?.timestamp?.let { onLoadOlder(workspace.id, it) }
                    },
                    onRefresh = {
                        onRefreshMessages(workspace.id)
                        holdFeedback = "正在刷新消息…"
                    },
                    onAlignChatForJump = { msgId, anchorScreenY ->
                        val idx = messages.indexOfFirst { it.id == msgId }
                        if (idx >= 0) {
                            val targetItem = idx + if (workspace.hasMore) 1 else 0
                            val desiredTopInChat = (anchorScreenY - chatBounds.top).coerceAtLeast(0f)
                            listState.scrollToItem(targetItem, scrollOffset = (-desiredTopInChat).toInt())
                            repeat(2) {
                                withFrameNanos {}
                                visibleUserRects[msgId]?.let { listState.scrollBy(it.top - anchorScreenY) }
                            }
                            withFrameNanos {}
                            returning = msgId
                        }
                    },
                    onDismiss = {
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
                copyToClipboard(context, "消息", target.content)
                holdFeedback = "已复制 Markdown"
            },
            onQuote = {
                chatViewModel.setQuotedMessage(target)
                composerExpanded = true
            },
            onForward = { targetAgentId ->
                workspace?.let { ws ->
                    onForwardMessage(ws.id, target.id, targetAgentId)
                    holdFeedback = "已转发给 Agent"
                }
            },
            onDismiss = { chatViewModel.setActionTarget(null) },
        )
    }

    if (showAgentsSheet && workspace != null) {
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
                holdFeedback = "已提交升级为项目"
            },
            onDismiss = { showUpgradeSheet = false },
        )
    }
}

/**
 * Exact Web Bloom Header (`WorkspaceUI.tsx:1094-1174`):
 * Row 1 (`.panel-header-top`): `menu` + title (`name · project`) + `.header-rail` (`view_kanban`, `folder_open`, `changes`)
 * Row 2 (`.workspace-info-bar`): `.agents-chip` + (`conversation-device` OR `GitBar`) + `ReportSwitch` + `Upgrade` + `Archive`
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
    onOpenDevices: () -> Unit,
    onTaskSearch: () -> Unit,
    onToggleReporting: (Boolean) -> Unit,
    onUpgrade: () -> Unit,
    onArchive: () -> Unit,
) {
    val bloom = LocalBloomColors.current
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
                modifier = Modifier.size(40.dp).bloomPressScale(menuInteraction, 0.90f),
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
                    text = workspace?.name ?: "Arteam",
                    fontSize = 19.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = (-0.35).sp,
                    color = bloom.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }

            // Exact `.header-rail` `--pane` pill RIGHT ON ROW 1!
            if (workspace != null) {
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
                        }
                    }
                }
            }
        }

        // Row 2 (`.workspace-info-bar`): `.agents-chip` + (`conversation-device` | `GitBar`) + `ReportSwitch` + `Upgrade` + `Archive`
        if (workspace != null) {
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
                    modifier = Modifier.widthIn(min = 42.dp, max = if (workspace.git != null) 114.dp else 145.dp).height(32.dp).bloomPressScale(agentsInteraction, 0.94f),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        workspace.agents.take(3).forEach { ag ->
                            BloomSprite(
                                agentName = ag.name,
                                avatar = ag.avatar,
                                phase = resolveBloomPhase(ag),
                                size = 18.dp,
                            )
                        }
                        val label = workspace.presenceLabel(member, state.connected)
                        if (label.isNotBlank()) Text(
                            text = label,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = bloom.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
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
                                text = (hostLabel ?: workspace.hostId) + if (!hostConnected) " · offline" else "",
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
                                drawPath(com.arteam.node.ui.components.BloomArtPaths.path("M4 5v6M12 6c0 4-8 1-8 5"),
                                    bloom.dim, style = Stroke(1.6f))
                            }
                        }
                        val g = workspace.git
                        val stats = buildList {
                            if (g.dirty > 0) add("●${g.dirty}")
                            if (g.ahead > 0) add("↑${g.ahead}")
                            if (g.behind > 0) add("↓${g.behind}")
                        }.joinToString(" ")
                        Text(branch, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, color = bloom.dim,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (stats.isNotEmpty()) Text(stats, fontSize = 12.sp, color = bloom.dim, maxLines = 1)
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

                // Worker `ReportSwitch`
                val link = workspace.projectLink
                if (link?.role == "worker") {
                    val reporting = !link.unreported
                    Surface(
                        onClick = { onToggleReporting(!reporting) },
                        shape = CircleShape,
                        color = if (reporting) bloom.sel else bloom.soft,
                        modifier = Modifier.height(28.dp),
                    ) {
                        Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                            Text(
                                text = if (reporting) "Report ✓" else "Solo",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = if (reporting) bloom.selink else bloom.dim,
                            )
                        }
                    }
                }

                // Upgrade standalone conversation -> Project (`promote_task`)
                if (workspace.task && link == null && !workspace.isArchived) {
                    Surface(
                        onClick = onUpgrade,
                        shape = CircleShape,
                        color = bloom.soft,
                        modifier = Modifier.height(28.dp),
                    ) {
                        Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                            Text("Upgrade", fontSize = 11.sp, fontWeight = FontWeight.Medium, color = bloom.dim)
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
