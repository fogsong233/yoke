package com.arteam.node.ui.screens.chat

import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Forward
import androidx.compose.material.icons.rounded.AddPhotoAlternate
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.NoticeLevel
import com.arteam.node.data.model.RunState
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.logic.StreamMerger
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.MarkdownImageCard
import com.arteam.node.ui.components.MarkdownView
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.components.BloomAgentOrb
import com.arteam.node.ui.components.BouncySurfaceCard
import com.arteam.node.ui.components.ComposerActionMode
import com.arteam.node.ui.components.ContextRingMeter
import com.arteam.node.ui.components.MorphingComposerButton
import com.arteam.node.ui.components.StreamingCursor
import com.arteam.node.ui.components.ThinkingShimmerBar
import com.arteam.node.ui.components.parseHexColor
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.StatusPill
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.arteam.node.ui.screens.chat.components.ChatComposer
import com.arteam.node.ui.screens.chat.components.AgentMessageCard
import com.arteam.node.ui.screens.chat.components.ManageAgentsSheet
import com.arteam.node.ui.screens.chat.components.MessageActionSheet
import com.arteam.node.ui.screens.chat.components.StartEmptyStage
import com.arteam.node.ui.screens.chat.components.SystemMessageBanner
import com.arteam.node.ui.screens.chat.components.UserMessageBubble
import com.arteam.node.ui.screens.chat.components.formatTime
import com.arteam.node.ui.screens.chat.components.resolveDisplayName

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
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val chatViewModel = remember(workspace?.id) { ChatViewModel() }
    val overlay by chatViewModel.uiState.collectAsState()
    val attachments = overlay.pendingAttachments
    val quotedMessage = overlay.quotedMessage
    val actionTarget = overlay.actionTarget
    val showAgentsSheet = overlay.showAgentsSheet
    val showSentRail = overlay.showSentOverlay
    var refreshing by remember(workspace?.id) { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var menuExpanded by remember { mutableStateOf(false) }
    var holdFeedback by remember { mutableStateOf<String?>(null) }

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
        }
    }

    val isAtBottom by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf true
            last.index >= info.totalItemsCount - 2
        }
    }

    val messages = workspace?.messages.orEmpty()
    val defaultAgent = workspace?.defaultAgent
    val host = state.hostById(workspace?.hostId)

    LaunchedEffect(workspace?.id, messages.size, messages.lastOrNull()?.content?.length) {
        if (workspace != null && messages.isNotEmpty() && prefs.autoScroll && isAtBottom) {
            listState.animateScrollToItem(messages.size - 1 + if (workspace.hasMore) 1 else 0)
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                navigationIcon = {
                    IconButton(onClick = onOpenDrawer) {
                        Icon(Icons.Rounded.Menu, contentDescription = "打开侧栏")
                    }
                },
                title = {
                    if (workspace == null) {
                        Text("Arteam", fontWeight = FontWeight.SemiBold)
                    } else {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(
                                    text = workspace.name,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (workspace.isBusy) {
                                    CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.8.dp)
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                val subtitleParts = buildList {
                                    host?.label?.let(::add)
                                    workspace.git?.branch?.let { add("⎇ $it") }
                                    defaultAgent?.model?.takeIf { it.isNotBlank() }?.let { add(it.substringAfterLast('/')) }
                                }
                                Text(
                                    text = subtitleParts.joinToString(" · ").ifEmpty { if (state.connected) "已连接" else "重连中…" },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                },
                actions = {
                    if (workspace != null) {
                        defaultAgent?.context?.let { ctx ->
                            Box(modifier = Modifier.padding(end = 4.dp), contentAlignment = Alignment.Center) {
                                ContextRingMeter(ratio = ctx.ratio, size = 22.dp)
                            }
                        }
                        if (!workspace.task) {
                            IconButton(onClick = { onOpenFiles(workspace.id, null) }) {
                                Icon(Icons.Rounded.FolderOpen, contentDescription = "文件与 Diff")
                            }
                        }
                        workspace.projectLink?.projectId?.let { pid ->
                            IconButton(onClick = { onOpenBoard(pid) }) {
                                Icon(Icons.Rounded.Dashboard, contentDescription = "看板")
                            }
                        }
                    }
                    Box {
                        IconButton(onClick = { menuExpanded = true }) {
                            Icon(Icons.Rounded.MoreVert, contentDescription = "更多操作")
                        }
                        DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                            DropdownMenuItem(
                                text = { Text("搜索消息") },
                                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                                onClick = { menuExpanded = false; onOpenSearch() },
                            )
                            DropdownMenuItem(
                                text = { Text("下载管理") },
                                leadingIcon = { Icon(Icons.Rounded.Download, contentDescription = null) },
                                onClick = { menuExpanded = false; onOpenDownloads() },
                            )
                            if (workspace != null) {
                                DropdownMenuItem(
                                    text = { Text("管理 Agents (${workspace.agents.size})") },
                                    leadingIcon = { Icon(Icons.Rounded.Group, contentDescription = null) },
                                    onClick = { menuExpanded = false; chatViewModel.setShowAgentsSheet(true) },
                                )
                                if (workspace.isBusy) {
                                    DropdownMenuItem(
                                        text = { Text("强制终止当前回合") },
                                        leadingIcon = { Icon(Icons.Rounded.StopCircle, contentDescription = null) },
                                        onClick = { menuExpanded = false; onAbort(workspace.id, defaultAgent?.id) },
                                    )
                                }
                                DropdownMenuItem(
                                    text = { Text(if (workspace.isArchived) "取消归档" else "归档会话") },
                                    leadingIcon = {
                                        Icon(
                                            if (workspace.isArchived) Icons.Rounded.Unarchive else Icons.Rounded.Archive,
                                            contentDescription = null,
                                        )
                                    },
                                    onClick = { menuExpanded = false; onToggleArchive(workspace) },
                                )
                            }
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("设置") },
                                leadingIcon = { Icon(Icons.Rounded.Settings, contentDescription = null) },
                                onClick = { menuExpanded = false; onOpenSettings() },
                            )
                        }
                    }
                },
            )
        },
        bottomBar = {
            if (workspace != null) {
                ChatComposer(
                    workspace = workspace,
                    state = state,
                    draft = draftText,
                    attachments = attachments,
                    quotedMessage = quotedMessage,
                    sending = sending,
                    onDraftChange = onDraftChange,
                    onClearQuote = { chatViewModel.setQuotedMessage(null) },
                    onPickImages = { imagePicker.launch(arrayOf("image/*")) },
                    onRemoveAttachment = { target -> chatViewModel.removeAttachment(target) },
                    onSend = {
                        if (sending) return@ChatComposer
                        val text = draftText.trim()
                        val files = attachments
                        if (text.isEmpty() && files.isEmpty()) return@ChatComposer
                        val quoteJson = quotedMessage?.let {
                            JSONObject()
                                .put("messageId", it.id)
                                .put("agentId", it.agentId ?: JSONObject.NULL)
                                .put("content", it.content.take(1200))
                        }
                        sending = true
                        scope.launch {
                            val ok = onSendMessage(workspace, draftText, files, quoteJson, null)
                            sending = false
                            if (ok) {
                                onDraftChange("")
                                chatViewModel.clearAfterSend()
                            } else {
                                Toast.makeText(context, "发送失败，请检查网络后重试", Toast.LENGTH_SHORT).show()
                            }
                        }
                    },
                    onSteer = {
                        if (sending) return@ChatComposer
                        val text = draftText.trim()
                        if (text.isEmpty() && attachments.isEmpty()) return@ChatComposer
                        val quoteJson = quotedMessage?.let {
                            JSONObject()
                                .put("messageId", it.id)
                                .put("agentId", it.agentId ?: JSONObject.NULL)
                                .put("content", it.content.take(1200))
                        }
                        sending = true
                        scope.launch {
                            val ok = onSendMessage(workspace, draftText, attachments, quoteJson, "steer")
                            sending = false
                            if (ok) {
                                onDraftChange("")
                                chatViewModel.clearAfterSend()
                            }
                        }
                    },
                    onStop = { onInterrupt(workspace.id, defaultAgent?.id) },
                )
            }
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding),
        ) {
            if (workspace == null) {
                StartEmptyStage(
                    connected = state.connected,
                    onNewChat = onNewChat,
                    onNewProject = onNewProject,
                    onOpenDrawer = onOpenDrawer,
                )
            } else if (!workspace.messagesLoaded && messages.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        CircularProgressIndicator(strokeWidth = 3.dp)
                        Text("正在加载对话记录…", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            } else {
                val sentMessages = remember(messages) { messages.filter { it.kind == "user" && it.content.isNotBlank() } }
                val swipeModifier = Modifier.pointerInput(workspace.id, showSentRail) {
                    var totalDx = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { totalDx = 0f },
                        onHorizontalDrag = { _, dragAmount -> totalDx += dragAmount },
                        onDragEnd = {
                            if (!showSentRail && totalDx < -120f && sentMessages.isNotEmpty()) {
                                chatViewModel.setShowSentOverlay(true)
                            } else if (showSentRail && totalDx > 100f) {
                                chatViewModel.setShowSentOverlay(false)
                            }
                        },
                    )
                }
                Box(modifier = Modifier.fillMaxSize().then(swipeModifier)) {
                PullToRefreshBox(
                    isRefreshing = refreshing,
                    onRefresh = {
                        refreshing = true
                        onRefreshMessages(workspace.id)
                        scope.launch {
                            delay(650L)
                            refreshing = false
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                ) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(
                        horizontal = if (prefs.compactMode) 10.dp else 14.dp,
                        vertical = if (prefs.compactMode) 8.dp else 12.dp,
                    ),
                    verticalArrangement = Arrangement.spacedBy(if (prefs.compactMode) 8.dp else 12.dp),
                ) {
                    if (workspace.hasMore) {
                        item(key = "load_older") {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                TextButton(
                                    enabled = !workspace.loadingOlder,
                                    onClick = {
                                        val firstTs = messages.firstOrNull()?.timestamp ?: return@TextButton
                                        onLoadOlder(workspace.id, firstTs)
                                    },
                                ) {
                                    if (workspace.loadingOlder) {
                                        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                                        Spacer(Modifier.width(8.dp))
                                        Text("加载中…")
                                    } else {
                                        Text("加载更早消息")
                                    }
                                }
                            }
                        }
                    }

                    if (messages.isEmpty()) {
                        item(key = "empty_ws") {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp, horizontal = 24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                defaultAgent?.let {
                                    BloomAgentOrb(
                                        avatar = it.avatar,
                                        accentColor = parseHexColor(it.color, MaterialTheme.colorScheme.primary),
                                        runState = it.state,
                                        size = 56.dp,
                                    )
                                }
                                Text(
                                    text = "开始和 ${defaultAgent?.name ?: workspace.name} 对话",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    text = "支持 Markdown、代码高亮、表格、图片上传和实时插话。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    items(messages, key = { it.id }) { msg ->
                        when (msg.kind) {
                            "user" -> UserMessageBubble(
                                message = msg,
                                imageLoader = imageLoader,
                                onCancelQueued = { onCancelQueued(workspace.id, msg.id) },
                                onDownloadUrl = onDownloadUrl,
                                onCopied = { holdFeedback = "已复制消息" },
                                onLongPressActions = { chatViewModel.setActionTarget(msg) },
                            )
                            "system" -> SystemMessageBanner(msg)
                            else -> AgentMessageCard(
                                message = msg,
                                agent = workspace.agents.firstOrNull { it.id == msg.agentId } ?: defaultAgent,
                                compact = prefs.compactMode,
                                imageLoader = imageLoader,
                                onOpenFile = { ref ->
                                    if (!workspace.task) onOpenFiles(workspace.id, ref)
                                },
                                onDownloadUrl = onDownloadUrl,
                                onLoadDetails = { onLoadMessageDetails(workspace.id, msg.id) },
                                onLoadSubagent = { taskId -> onLoadSubagentEvents(workspace.id, msg.id, taskId) },
                                onCancelSubagent = { taskId ->
                                    onCancelSubagent(workspace.id, msg.agentId ?: defaultAgent?.id.orEmpty(), taskId)
                                },
                                onCopied = { holdFeedback = "已复制回复" },
                                onLongPressActions = { chatViewModel.setActionTarget(msg) },
                            )
                        }
                    }
                }
                }

                // Bloom signature swipe-left Sent Messages quick-jump overlay
                AnimatedVisibility(
                    visible = showSentRail,
                    enter = fadeIn() + slideInHorizontally { it / 2 },
                    exit = fadeOut() + slideOutHorizontally { it / 2 },
                    modifier = Modifier.align(Alignment.CenterEnd).fillMaxSize(),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.36f))
                            .clickable { chatViewModel.setShowSentOverlay(false) },
                        contentAlignment = Alignment.CenterEnd,
                    ) {
                        Surface(
                            modifier = Modifier
                                .padding(12.dp)
                                .widthIn(max = 300.dp)
                                .fillMaxWidth(0.84f)
                                .heightIn(max = 520.dp)
                                .clickable(enabled = false) {},
                            shape = RoundedCornerShape(24.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            tonalElevation = 6.dp,
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        "已发送消息 (${sentMessages.size})",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.weight(1f),
                                    )
                                    IconButton(onClick = { chatViewModel.setShowSentOverlay(false) }, modifier = Modifier.size(28.dp)) {
                                        Icon(Icons.Rounded.Close, contentDescription = "关闭", modifier = Modifier.size(16.dp))
                                    }
                                }
                                LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    items(sentMessages.reversed(), key = { "sent_${it.id}" }) { sm ->
                                        Surface(
                                            shape = RoundedCornerShape(14.dp),
                                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                                            modifier = Modifier.fillMaxWidth().clickable {
                                                val idx = messages.indexOfFirst { it.id == sm.id }
                                                chatViewModel.setShowSentOverlay(false)
                                                if (idx >= 0) {
                                                    val offset = if (workspace.hasMore) 1 else 0
                                                    scope.launch { listState.animateScrollToItem(idx + offset) }
                                                }
                                            },
                                        ) {
                                            Column(Modifier.padding(10.dp)) {
                                                Text(
                                                    text = sm.content,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    maxLines = 2,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Text(
                                                    text = formatTime(sm.timestamp),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Floating expressive long-press copy feedback pill
                AnimatedVisibility(
                    visible = holdFeedback != null,
                    enter = fadeIn() + expandVertically(),
                    exit = fadeOut() + shrinkVertically(),
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = 12.dp),
                ) {
                    StatusPill(
                        label = holdFeedback.orEmpty(),
                        containerColor = MaterialTheme.colorScheme.inverseSurface,
                        contentColor = MaterialTheme.colorScheme.inverseOnSurface,
                    )
                }

                // Scroll to bottom floating pill
                AnimatedVisibility(
                    visible = !isAtBottom && messages.size > 4 && !showSentRail,
                    enter = fadeIn() + expandVertically(),
                    exit = fadeOut() + shrinkVertically(),
                    modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
                ) {
                    SmallFloatingActionButton(
                        onClick = {
                            scope.launch { listState.animateScrollToItem(messages.lastIndex.coerceAtLeast(0)) }
                        },
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    ) {
                        Icon(Icons.Rounded.ArrowDownward, contentDescription = "回到底部")
                    }
                }
                }
            }
        }
    }

    // Long-press Message Action Sheet (Copy / Quote / Forward)
    actionTarget?.let { target ->
        if (workspace != null) {
            MessageActionSheet(
                message = target,
                agents = workspace.agents,
                onCopy = {
                    copyToClipboard(context, "消息", target.content)
                    holdFeedback = "已复制"
                },
                onQuote = { chatViewModel.setQuotedMessage(target) },
                onForward = { targetAgentId ->
                    onForwardMessage(workspace.id, target.id, targetAgentId)
                    holdFeedback = "已转发"
                },
                onDismiss = { chatViewModel.setActionTarget(null) },
            )
        }
    }

    // Manage Workspace Agents Sheet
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

