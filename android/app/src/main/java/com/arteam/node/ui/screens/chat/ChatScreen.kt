package com.arteam.node.ui.screens.chat

import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import kotlin.math.abs
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomSprite
import com.arteam.node.ui.components.BloomStopAllIcon
import com.arteam.node.ui.components.resolveBloomPhase
import com.arteam.node.ui.screens.chat.components.AgentMessageCard
import com.arteam.node.ui.screens.chat.components.ChatComposer
import com.arteam.node.ui.screens.chat.components.ManageAgentsSheet
import com.arteam.node.ui.screens.chat.components.MessageActionSheet
import com.arteam.node.ui.screens.chat.components.SentMessagesView
import com.arteam.node.ui.screens.chat.components.StartEmptyStage
import com.arteam.node.ui.screens.chat.components.SystemMessageBanner
import com.arteam.node.ui.screens.chat.components.UserMessageBubble
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.screens.chat.components.resolveDisplayName
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class PendingAttachment(val uri: Uri, val name: String)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatScreen(
    state: CenterUiState,
    workspace: WorkspaceInfo?,
    prefs: AppearancePrefs,
    imageLoader: ImageLoader,
    draftText: String,
    onDraftChange: (String) -> Unit,
    onOpenDrawer: () -> Unit,
    onOpenSearch: () -> Unit,
    onOpenBoard: (String) -> Unit,
    onOpenFiles: (String, String?) -> Unit,
    onOpenDownloads: () -> Unit,
    onOpenSettings: () -> Unit,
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
    onCancelWakeup: (wsId: String, agentId: String) -> Unit,
    onInterrupt: (String, String?) -> Unit,
    onAbort: (String, String?) -> Unit,
    onCancelQueued: (String, String) -> Unit,
    onToggleArchive: (WorkspaceInfo) -> Unit,
    onDownloadUrl: (String, String?) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val chatViewModel = remember(workspace?.id) { ChatViewModel() }
    val overlay by chatViewModel.uiState.collectAsState()
    val attachments = overlay.pendingAttachments
    val quotedMessage = overlay.quotedMessage
    val actionTarget = overlay.actionTarget
    val showAgentsSheet = overlay.showAgentsSheet
    val showSentView = overlay.showSentOverlay

    var composerExpanded by remember(workspace?.id) { mutableStateOf(draftText.isNotEmpty()) }
    var refreshing by remember(workspace?.id) { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var menuExpanded by remember { mutableStateOf(false) }
    var holdFeedback by remember { mutableStateOf<String?>(null) }

    // Real-time left-swipe tracking for Web Bloom `mobileSwipe.ts` Sent View morph
    var stageWidthPx by remember { mutableFloatStateOf(1080f) }
    var swipeLeftPx by remember { mutableFloatStateOf(0f) }
    val swipePhase = remember(swipeLeftPx, stageWidthPx) {
        (swipeLeftPx / (stageWidthPx * 0.42f).coerceAtLeast(1f)).coerceIn(0f, 1f)
    }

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

    val isAtBottom by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf true
            last.index >= info.totalItemsCount - 2
        }
    }

    // Auto-collapse empty composer to reading FAB when user starts scrolling the conversation
    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress && composerExpanded && draftText.isEmpty() && attachments.isEmpty() && quotedMessage == null) {
            composerExpanded = false
        }
    }

    val messages = workspace?.messages.orEmpty()
    val defaultAgent = workspace?.defaultAgent
    val host = state.hostById(workspace?.hostId)
    val sentMessages = remember(messages) { messages.filter { it.kind == "user" && it.from == null } }

    LaunchedEffect(workspace?.id, messages.size, messages.lastOrNull()?.content?.length) {
        if (workspace != null && messages.isNotEmpty() && prefs.autoScroll && isAtBottom) {
            listState.animateScrollToItem(messages.size - 1 + if (workspace.hasMore) 1 else 0)
        }
    }

    fun dispatchSend(deliveryMode: String?) {
        if (workspace == null || sending) return
        val text = draftText.trim()
        val files = attachments
        if (text.isEmpty() && files.isEmpty()) return
        val quoteJson = quotedMessage?.let {
            JSONObject()
                .put("messageId", it.id)
                .put("agentId", it.agentId ?: JSONObject.NULL)
                .put("content", it.content.take(1200))
        }
        sending = true
        scope.launch {
            val ok = onSendMessage(workspace, draftText, files, quoteJson, deliveryMode)
            sending = false
            if (ok) {
                onDraftChange("")
                chatViewModel.clearAfterSend()
                composerExpanded = false
            } else {
                Toast.makeText(context, "发送失败，请检查网络后重试", Toast.LENGTH_SHORT).show()
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bloom.bg)
            .onSizeChanged { stageWidthPx = it.width.toFloat().coerceAtLeast(1f) },
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Exact Web Bloom Transparent `--bg` Two-Row Header (NO Material TopAppBar!)
            BloomChatHeader(
                state = state,
                workspace = workspace,
                hostLabel = host?.label,
                menuExpanded = menuExpanded,
                onMenuExpandedChange = { menuExpanded = it },
                onOpenDrawer = onOpenDrawer,
                onOpenAgents = { chatViewModel.setShowAgentsSheet(true) },
                onOpenBoard = { pid -> onOpenBoard(pid) },
                onOpenFiles = { wsId -> onOpenFiles(wsId, null) },
                onOpenSearch = onOpenSearch,
                onOpenSent = { chatViewModel.setShowSentOverlay(true) },
                onOpenSettings = onOpenSettings,
                onInterrupt = { workspace?.let { onInterrupt(it.id, defaultAgent?.id) } },
                onAbort = { workspace?.let { onAbort(it.id, defaultAgent?.id) } },
                onToggleArchive = { workspace?.let(onToggleArchive) },
            )

            // Signature Bloom Arched `--pane` Message Sheet (`28dp` top corners over colored `--bg`)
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
                    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
                    color = bloom.pane,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .pointerInput(workspace.id, sentMessages.size) {
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false)
                                if (sentMessages.isEmpty()) return@awaitEachGesture
                                val slop = viewConfiguration.touchSlop
                                var totalDx = 0f
                                var totalDy = 0f
                                var lockedLeft = false
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    if (!change.pressed) {
                                        if (lockedLeft) {
                                            val phase = (swipeLeftPx / (stageWidthPx * 0.42f).coerceAtLeast(1f)).coerceIn(0f, 1f)
                                            if (phase >= 0.38f) {
                                                chatViewModel.setShowSentOverlay(true)
                                            }
                                            swipeLeftPx = 0f
                                        }
                                        break
                                    }
                                    val delta = change.positionChange()
                                    if (!lockedLeft) {
                                        if (change.isConsumed) break
                                        totalDx += delta.x
                                        totalDy += delta.y
                                        if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) {
                                            // Vertical scroll — do not consume
                                            break
                                        }
                                        if (totalDx > slop) {
                                            // Rightward drag belongs to ModalNavigationDrawer — do not consume
                                            break
                                        }
                                        if (totalDx < -slop && abs(totalDx) > abs(totalDy)) {
                                            lockedLeft = true
                                            change.consume()
                                            swipeLeftPx = (-totalDx - slop).coerceIn(0f, stageWidthPx * 0.6f)
                                        }
                                    } else {
                                        change.consume()
                                        swipeLeftPx = (swipeLeftPx - delta.x).coerceIn(0f, stageWidthPx * 0.6f)
                                    }
                                }
                                swipeLeftPx = 0f
                            }
                        },
                ) {
                    Box(modifier = Modifier.fillMaxSize()) {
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
                                        start = 16.dp,
                                        end = 16.dp,
                                        top = 14.dp,
                                        bottom = navBottom + if (composerExpanded || draftText.isNotEmpty()) 108.dp else 94.dp,
                                    ),
                                    verticalArrangement = Arrangement.spacedBy(if (prefs.compactMode) 12.dp else 18.dp),
                                ) {
                                    if (workspace.hasMore) {
                                        item(key = "load_more") {
                                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                                Surface(
                                                    onClick = {
                                                        messages.firstOrNull()?.timestamp?.let { onLoadOlder(workspace.id, it) }
                                                    },
                                                    shape = CircleShape,
                                                    color = bloom.soft,
                                                ) {
                                                    Text(
                                                        "加载更早消息",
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
                                                        text = defaultAgent?.name ?: "开始新对话",
                                                        fontSize = 18.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        color = bloom.ink,
                                                    )
                                                    Text(
                                                        text = "点击右下角按钮开始对话",
                                                        style = MaterialTheme.typography.bodySmall,
                                                        color = bloom.dim,
                                                    )
                                                }
                                            }
                                        }
                                    }

                                    items(messages, key = { it.id }) { msg ->
                                        when (msg.kind) {
                                            "user" -> {
                                                val morphCorner = lerp(7.dp, 24.dp, swipePhase)
                                                UserMessageBubble(
                                                    message = msg,
                                                    imageLoader = imageLoader,
                                                    bottomEndRadius = morphCorner,
                                                    onCancelQueued = { onCancelQueued(workspace.id, msg.id) },
                                                    onDownloadUrl = onDownloadUrl,
                                                    onCopied = { holdFeedback = "已复制消息" },
                                                    onLongPressActions = { chatViewModel.setActionTarget(msg) },
                                                )
                                            }
                                            "system" -> Box(
                                                modifier = Modifier.graphicsLayer {
                                                    translationX = -swipePhase * 120f
                                                    alpha = 1f - swipePhase * 0.85f
                                                },
                                            ) {
                                                SystemMessageBanner(msg)
                                            }
                                            else -> Box(
                                                modifier = Modifier.graphicsLayer {
                                                    translationX = -swipePhase * 120f
                                                    alpha = 1f - swipePhase * 0.85f
                                                },
                                            ) {
                                                AgentMessageCard(
                                                    message = msg,
                                                    agent = workspace.agents.firstOrNull { it.id == msg.agentId } ?: defaultAgent,
                                                    compact = prefs.compactMode,
                                                    imageLoader = imageLoader,
                                                    onOpenFile = { path -> onOpenFiles(workspace.id, path) },
                                                    onDownloadUrl = onDownloadUrl,
                                                    onLoadDetails = { onLoadMessageDetails(workspace.id, msg.id) },
                                                    onLoadSubagent = { taskId -> onLoadSubagentEvents(workspace.id, msg.id, taskId) },
                                                    onCancelSubagent = { taskId -> onCancelSubagent(workspace.id, msg.id, taskId) },
                                                    onCopied = { holdFeedback = "已复制回复" },
                                                    onLongPressActions = { chatViewModel.setActionTarget(msg) },
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Bloom Scroll-to-bottom circular button
                        androidx.compose.animation.AnimatedVisibility(
                            visible = !isAtBottom && messages.isNotEmpty(),
                            enter = scaleIn(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                            exit = scaleOut(tween(180)) + fadeOut(tween(140)),
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .navigationBarsPadding()
                                .imePadding()
                                .padding(end = 20.dp, bottom = if (composerExpanded || draftText.isNotEmpty()) 92.dp else 82.dp),
                        ) {
                            Surface(
                                onClick = {
                                    scope.launch {
                                        listState.animateScrollToItem(messages.size - 1 + if (workspace.hasMore) 1 else 0)
                                    }
                                },
                                shape = CircleShape,
                                color = bloom.pane,
                                shadowElevation = 4.dp,
                                modifier = Modifier.size(40.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(Icons.Rounded.ArrowDownward, contentDescription = "回到底部", tint = bloom.dim, modifier = Modifier.size(20.dp))
                                }
                            }
                        }

                        // Bloom Floating Toast Pill (`bloom-sprout`)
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

                        // Floating Bloom Idle FAB <-> Expanding `28dp` Composer Capsule
                        ChatComposer(
                            workspace = workspace,
                            state = state,
                            draft = draftText,
                            attachments = attachments,
                            quotedMessage = quotedMessage,
                            sending = sending,
                            expanded = composerExpanded,
                            onExpandedChange = { composerExpanded = it },
                            onDraftChange = onDraftChange,
                            onClearQuote = { chatViewModel.setQuotedMessage(null) },
                            onPickImages = { imagePicker.launch(arrayOf("image/*")) },
                            onRemoveAttachment = { chatViewModel.removeAttachment(it) },
                            onSend = { dispatchSend(null) },
                            onSteer = { dispatchSend("steer") },
                            onQueue = { dispatchSend("queue") },
                            onStop = { onInterrupt(workspace.id, defaultAgent?.id) },
                            modifier = Modifier.align(Alignment.BottomCenter),
                        )
                    }
                }
            }
        }

        // Full-Screen Gesture-Driven Bloom Sent View (`sent.css` + `mobileSwipe.ts`)
        AnimatedVisibility(
            visible = showSentView && workspace != null,
            enter = slideInHorizontally(tween(320, easing = BloomEase)) { it / 4 } + fadeIn(tween(200)),
            exit = slideOutHorizontally(tween(220)) { it / 4 } + fadeOut(tween(160)),
            modifier = Modifier.fillMaxSize(),
        ) {
            SentMessagesView(
                sentMessages = sentMessages,
                onJumpToMessage = { msgId ->
                    chatViewModel.setShowSentOverlay(false)
                    val idx = messages.indexOfFirst { it.id == msgId }
                    if (idx >= 0) {
                        scope.launch {
                            listState.animateScrollToItem(idx + if (workspace?.hasMore == true) 1 else 0)
                        }
                    }
                },
                onDismiss = { chatViewModel.setShowSentOverlay(false) },
            )
        }
    }

    // Bloom Message Action Sheet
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

    // Bloom Manage Agents Sheet
    if (showAgentsSheet && workspace != null) {
        ManageAgentsSheet(
            workspace = workspace,
            state = state,
            onAddAgent = { name, model, avatar, color, effort ->
                onAddAgent(workspace.id, name, model, avatar, color, effort)
            },
            onRemoveAgent = { agentId -> onRemoveAgent(workspace.id, agentId) },
            onClearContext = { agentId -> onClearContext(workspace.id, agentId) },
            onCancelWakeup = { agentId -> onCancelWakeup(workspace.id, agentId) },
            onDismiss = { chatViewModel.setShowAgentsSheet(false) },
        )
    }
}

/**
 * Exact Web Bloom transparent `--bg` two-row header:
 * Row 1: 40dp menu button + bold title + busy red `.ui-interrupts` pill + clean overflow menu (NO Downloads).
 * Row 2: `--pane` `.agents-chip` pill with live BloomSprites + git/device info + `--pane` `.header-rail` pill.
 */
@Composable
private fun BloomChatHeader(
    state: CenterUiState,
    workspace: WorkspaceInfo?,
    hostLabel: String?,
    menuExpanded: Boolean,
    onMenuExpandedChange: (Boolean) -> Unit,
    onOpenDrawer: () -> Unit,
    onOpenAgents: () -> Unit,
    onOpenBoard: (String) -> Unit,
    onOpenFiles: (String) -> Unit,
    onOpenSearch: () -> Unit,
    onOpenSent: () -> Unit,
    onOpenSettings: () -> Unit,
    onInterrupt: () -> Unit,
    onAbort: () -> Unit,
    onToggleArchive: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(bloom.bg)
            .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = if (workspace != null) 8.dp else 4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        // Row 1: Menu + Title + Interrupt Pill + Overflow Menu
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
                    Icon(Icons.Rounded.Menu, contentDescription = "打开侧栏", tint = bloom.ink, modifier = Modifier.size(22.dp))
                }
            }

            Text(
                text = workspace?.name ?: "Arteam",
                fontSize = 19.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.35).sp,
                color = bloom.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )

            // Red tinted `.ui-interrupts` pill when busy
            if (workspace?.isBusy == true) {
                Surface(
                    onClick = onInterrupt,
                    shape = RoundedCornerShape(16.dp),
                    color = bloom.mix(bloom.error, bloom.bg, 0.14f),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        BloomStopAllIcon(size = 15.dp, tint = bloom.error)
                        Text("停止", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = bloom.error)
                    }
                }
            }

            Box {
                IconButton(onClick = { onMenuExpandedChange(true) }, modifier = Modifier.size(38.dp)) {
                    Icon(Icons.Rounded.MoreHoriz, contentDescription = "更多操作", tint = bloom.dim, modifier = Modifier.size(21.dp))
                }
                DropdownMenu(
                    expanded = menuExpanded,
                    onDismissRequest = { onMenuExpandedChange(false) },
                    containerColor = bloom.pane,
                    shape = RoundedCornerShape(20.dp),
                ) {
                    if (workspace != null) {
                        DropdownMenuItem(
                            text = { Text("已发送消息", color = bloom.ink) },
                            leadingIcon = { Icon(Icons.Rounded.History, contentDescription = null, tint = bloom.dim) },
                            onClick = { onMenuExpandedChange(false); onOpenSent() },
                        )
                        DropdownMenuItem(
                            text = { Text("管理 Agents (${workspace.agents.size})", color = bloom.ink) },
                            leadingIcon = { Icon(Icons.Rounded.Group, contentDescription = null, tint = bloom.dim) },
                            onClick = { onMenuExpandedChange(false); onOpenAgents() },
                        )
                        if (workspace.isBusy) {
                            DropdownMenuItem(
                                text = { Text("强制终止回合", color = bloom.error) },
                                leadingIcon = { Icon(Icons.Rounded.StopCircle, contentDescription = null, tint = bloom.error) },
                                onClick = { onMenuExpandedChange(false); onAbort() },
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(if (workspace.isArchived) "取消归档" else "归档会话", color = bloom.ink) },
                            leadingIcon = {
                                Icon(
                                    if (workspace.isArchived) Icons.Rounded.Unarchive else Icons.Rounded.Archive,
                                    contentDescription = null,
                                    tint = bloom.dim,
                                )
                            },
                            onClick = { onMenuExpandedChange(false); onToggleArchive() },
                        )
                        HorizontalDivider(color = bloom.rule)
                    }
                    DropdownMenuItem(
                        text = { Text("设置与下载管理", color = bloom.ink) },
                        leadingIcon = { Icon(Icons.Rounded.Settings, contentDescription = null, tint = bloom.dim) },
                        onClick = { onMenuExpandedChange(false); onOpenSettings() },
                    )
                }
            }
        }

        // Row 2 (`.workspace-info-bar`): `--pane` `.agents-chip` + git/host info + `--pane` `.header-rail`
        if (workspace != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // `.agents-chip` `--pane` pill (`16dp` radius, `32dp` height) with live BloomSprites
                val agentsInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onOpenAgents,
                    interactionSource = agentsInteraction,
                    shape = RoundedCornerShape(16.dp),
                    color = bloom.pane,
                    modifier = Modifier.height(32.dp).bloomPressScale(agentsInteraction, 0.94f),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        workspace.agents.take(3).forEach { ag ->
                            BloomSprite(
                                agentName = ag.name,
                                avatar = ag.avatar,
                                phase = resolveBloomPhase(ag),
                                size = 17.dp,
                            )
                        }
                        val label = workspace.defaultAgent?.model?.substringAfterLast('/')
                            ?.takeIf { it.isNotBlank() }
                            ?: workspace.defaultAgent?.name
                            ?: "Agent"
                        Text(
                            text = label,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = bloom.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                // Git branch / host subtitle
                val meta = buildList {
                    workspace.git?.branch?.let { add("⎇ $it") }
                    hostLabel?.let(::add)
                    if (!state.connected) add("重连中")
                }.joinToString(" · ")
                Text(
                    text = meta,
                    fontSize = 11.5.sp,
                    color = bloom.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )

                // `.header-rail` grouped `--pane` pill (`16dp` radius, `32dp` height)
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = bloom.pane,
                    modifier = Modifier.height(32.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 2.dp),
                    ) {
                        workspace.projectLink?.projectId?.let { pid ->
                            IconButton(
                                onClick = { onOpenBoard(pid) },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(Icons.Rounded.Dashboard, contentDescription = "看板", tint = bloom.dim, modifier = Modifier.size(17.dp))
                            }
                        }
                        if (!workspace.task) {
                            IconButton(
                                onClick = { onOpenFiles(workspace.id) },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(Icons.Rounded.FolderOpen, contentDescription = "文件与变更", tint = bloom.dim, modifier = Modifier.size(17.dp))
                            }
                        }
                        IconButton(
                            onClick = onOpenSearch,
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(Icons.Rounded.Search, contentDescription = "搜索", tint = bloom.dim, modifier = Modifier.size(17.dp))
                        }
                    }
                }
            }
        }
    }
}
