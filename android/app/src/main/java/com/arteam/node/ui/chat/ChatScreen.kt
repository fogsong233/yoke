package com.arteam.node.ui.chat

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
import com.arteam.node.client.AgentInfo
import com.arteam.node.client.AppearancePrefs
import com.arteam.node.client.CenterUiState
import com.arteam.node.client.ChatMessage
import com.arteam.node.client.ImageLoader
import com.arteam.node.client.MessageStatus
import com.arteam.node.client.NoticeLevel
import com.arteam.node.client.RunState
import com.arteam.node.client.StreamEvent
import com.arteam.node.client.StreamMerger
import com.arteam.node.client.WorkspaceInfo
import com.arteam.node.ui.markdown.MarkdownImageCard
import com.arteam.node.ui.markdown.MarkdownView
import com.arteam.node.ui.markdown.copyToClipboard
import com.arteam.node.ui.motion.BloomAgentOrb
import com.arteam.node.ui.motion.BouncySurfaceCard
import com.arteam.node.ui.motion.ComposerActionMode
import com.arteam.node.ui.motion.ContextRingMeter
import com.arteam.node.ui.motion.MorphingComposerButton
import com.arteam.node.ui.motion.StreamingCursor
import com.arteam.node.ui.motion.ThinkingShimmerBar
import com.arteam.node.ui.motion.parseHexColor
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.StatusPill
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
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
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    var attachments by remember(workspace?.id) { mutableStateOf<List<PendingAttachment>>(emptyList()) }
    var quotedMessage by remember(workspace?.id) { mutableStateOf<ChatMessage?>(null) }
    var actionTarget by remember(workspace?.id) { mutableStateOf<ChatMessage?>(null) }
    var showAgentsSheet by remember(workspace?.id) { mutableStateOf(false) }
    var refreshing by remember(workspace?.id) { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var menuExpanded by remember { mutableStateOf(false) }
    var showSentRail by remember(workspace?.id) { mutableStateOf(false) }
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
            attachments = (attachments + next).take(8)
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
                                    onClick = { menuExpanded = false; showAgentsSheet = true },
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
                    onClearQuote = { quotedMessage = null },
                    onPickImages = { imagePicker.launch(arrayOf("image/*")) },
                    onRemoveAttachment = { target -> attachments = attachments.filterNot { it.uri == target.uri } },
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
                                attachments = emptyList()
                                quotedMessage = null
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
                                attachments = emptyList()
                                quotedMessage = null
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
                                showSentRail = true
                            } else if (showSentRail && totalDx > 100f) {
                                showSentRail = false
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
                                onLongPressActions = { actionTarget = msg },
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
                                onLongPressActions = { actionTarget = msg },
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
                            .clickable { showSentRail = false },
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
                                    IconButton(onClick = { showSentRail = false }, modifier = Modifier.size(28.dp)) {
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
                                                showSentRail = false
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
                onQuote = { quotedMessage = target },
                onForward = { targetAgentId ->
                    onForwardMessage(workspace.id, target.id, targetAgentId)
                    holdFeedback = "已转发"
                },
                onDismiss = { actionTarget = null },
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
            onDismiss = { showAgentsSheet = false },
        )
    }
}

@Composable
private fun StartEmptyStage(
    connected: Boolean,
    onNewChat: () -> Unit,
    onNewProject: () -> Unit,
    onOpenDrawer: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        BloomAgentOrb(
            avatar = "✦",
            accentColor = MaterialTheme.colorScheme.primary,
            runState = if (connected) RunState.IDLE else RunState.WAITING,
            size = 72.dp,
        )
        Spacer(Modifier.height(20.dp))
        Text("Arteam", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        Text(
            text = if (connected) "选择已有会话，或直接开始一个新任务" else "正在连接 Center…",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(28.dp))
        Column(
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BouncySurfaceCard(onClick = onNewChat, containerColor = MaterialTheme.colorScheme.primaryContainer) {
                Row(modifier = Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimaryContainer)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text("新建独立对话", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
                        Text("快速提问或让任意在线设备执行任务", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.8f))
                    }
                }
            }
            BouncySurfaceCard(onClick = onNewProject, containerColor = MaterialTheme.colorScheme.surfaceContainerHigh) {
                Row(modifier = Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.CreateNewFolder, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text("新建项目", style = MaterialTheme.typography.titleMedium)
                        Text("绑定代码仓库、任务看板与多 Agent 协作", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            TextButton(onClick = onOpenDrawer, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                Text("浏览侧栏会话")
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun UserMessageBubble(
    message: ChatMessage,
    imageLoader: ImageLoader,
    onCancelQueued: () -> Unit,
    onDownloadUrl: (String, String?) -> Unit,
    onCopied: () -> Unit,
    onLongPressActions: () -> Unit,
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.End,
    ) {
        if (message.from != null) {
            Text(
                text = "来自 ${message.from.name}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(end = 8.dp, bottom = 2.dp),
            )
        }
        Surface(
            modifier = Modifier
                .widthIn(max = 310.dp)
                .clip(RoundedCornerShape(topStart = 22.dp, topEnd = 6.dp, bottomStart = 22.dp, bottomEnd = 22.dp))
                .combinedClickable(
                    onClick = {},
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        onLongPressActions()
                    },
                ),
            shape = RoundedCornerShape(topStart = 22.dp, topEnd = 6.dp, bottomStart = 22.dp, bottomEnd = 22.dp),
            color = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
                if (message.content.isNotEmpty()) {
                    Text(
                        text = message.content,
                        style = MaterialTheme.typography.bodyLarge,
                    )
                }
                if (message.status == MessageStatus.QUEUED || message.steering) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Rounded.Schedule, contentDescription = null, modifier = Modifier.size(13.dp))
                        Text(
                            text = if (message.steering) "实时插话中" else "排队等待中",
                            style = MaterialTheme.typography.labelSmall,
                        )
                        if (message.status == MessageStatus.QUEUED && !message.steering) {
                            Text(
                                text = "撤回",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.error,
                                modifier = Modifier.clickable(onClick = onCancelQueued),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SystemMessageBanner(message: ChatMessage) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.7f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Rounded.Info, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                text = message.content,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun AgentMessageCard(
    message: ChatMessage,
    agent: AgentInfo?,
    compact: Boolean,
    imageLoader: ImageLoader,
    onOpenFile: (String) -> Unit,
    onDownloadUrl: (String, String?) -> Unit,
    onLoadDetails: () -> Unit,
    onLoadSubagent: (String) -> Unit,
    onCancelSubagent: (String) -> Unit,
    onCopied: () -> Unit,
    onLongPressActions: () -> Unit,
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val semantic = LocalSemanticColors.current
    val accent = parseHexColor(agent?.color.orEmpty(), MaterialTheme.colorScheme.primary)
    val streaming = message.status == MessageStatus.STREAMING
    var stepsExpanded by remember(message.id) { mutableStateOf(false) }

    val toolAndThoughtEvents = remember(message.events) {
        message.events.filter { it.kind in setOf("thinking", "tool_use", "subagent_start", "retry", "notice") }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(if (compact) 4.dp else 6.dp),
    ) {
        // Header row: Bloom orb + name + meta badges + copy
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BloomAgentOrb(
                avatar = agent?.avatar ?: "✦",
                accentColor = accent,
                runState = if (streaming) RunState.WORKING else RunState.IDLE,
                size = 28.dp,
            )
            Text(
                text = agent?.name ?: "Agent",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            message.model?.takeIf { it.isNotBlank() }?.let { model ->
                Text(
                    text = model.substringAfterLast('/') + (message.effort?.let { " · $it" } ?: ""),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
            Spacer(Modifier.weight(1f))
            if (message.timestamp > 0L) {
                Text(
                    text = formatTime(message.timestamp),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (message.content.isNotBlank()) {
                IconButton(
                    onClick = onLongPressActions,
                    modifier = Modifier.size(28.dp),
                ) {
                    Icon(Icons.Rounded.MoreVert, contentDescription = "操作", modifier = Modifier.size(16.dp))
                }
                IconButton(
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        copyToClipboard(context, "回复", message.content)
                        onCopied()
                    },
                    modifier = Modifier.size(28.dp),
                ) {
                    Icon(Icons.Rounded.ContentCopy, contentDescription = "复制", modifier = Modifier.size(15.dp))
                }
            }
        }

        // Live thinking card with custom shimmer bar
        if (message.liveThinking != null) {
            LiveThinkingCard(message.liveThinking, message.liveThinkingSince)
        }

        // Collapsible step / tool / thinking / subagent summary
        if (toolAndThoughtEvents.isNotEmpty() || message.isSummary) {
            val toolCount = toolAndThoughtEvents.count { it.kind == "tool_use" }
            val subCount = toolAndThoughtEvents.count { it.kind == "subagent_start" }
            val thinkCount = toolAndThoughtEvents.count { it.kind == "thinking" }
            val label = buildList {
                if (thinkCount > 0) add("思考 $thinkCount")
                if (toolCount > 0) add("工具 $toolCount")
                if (subCount > 0) add("子任务 $subCount")
                if (isEmpty() && message.isSummary) add("展开执行详情")
            }.joinToString(" · ")

            // Show retries inline always so transient errors are immediately visible
            toolAndThoughtEvents.filter { it.kind == "retry" || it.kind == "notice" }.forEach { ev ->
                NoticeEventCard(ev)
            }

            if (label.isNotEmpty()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .clickable {
                            stepsExpanded = !stepsExpanded
                            if (stepsExpanded && message.isSummary) onLoadDetails()
                        },
                ) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Rounded.Build,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f),
                            )
                            if (streaming) {
                                CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp)
                                Spacer(Modifier.width(6.dp))
                            }
                            Icon(
                                if (stepsExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        AnimatedVisibility(visible = stepsExpanded) {
                            Column(
                                modifier = Modifier.padding(top = 8.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                toolAndThoughtEvents.forEach { ev ->
                                    when (ev.kind) {
                                        "thinking" -> ThinkingBlockRow(ev)
                                        "tool_use" -> ToolCallCard(ev, onOpenFile)
                                        "subagent_start" -> SubAgentCard(
                                            ev = ev,
                                            onLoad = { ev.subagent?.taskId?.let(onLoadSubagent) },
                                            onCancel = { ev.subagent?.taskId?.let(onCancelSubagent) },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Main Markdown reply body
        if (message.content.isNotEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                color = if (message.status == MessageStatus.ERROR) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f)
                else MaterialTheme.colorScheme.surfaceContainerLowest,
            ) {
                Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                    MarkdownView(
                        markdown = message.content,
                        imageLoader = imageLoader,
                        onOpenFile = onOpenFile,
                        onDownloadUrl = onDownloadUrl,
                    )
                    if (streaming) {
                        Spacer(Modifier.height(4.dp))
                        StreamingCursor()
                    }
                }
            }
        } else if (streaming && message.liveThinking == null) {
            ThinkingShimmerBar(modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp))
        }

        // Completion footer pills
        if (!streaming && (message.thinking != null || message.status == MessageStatus.ERROR)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (message.status == MessageStatus.ERROR) {
                    StatusPill("异常结束", MaterialTheme.colorScheme.errorContainer, MaterialTheme.colorScheme.onErrorContainer)
                }
                message.thinking?.takeIf { it.durationMs > 0 }?.let { stats ->
                    Text(
                        text = "思考 ${formatDuration(stats.durationMs)}" + (if (stats.tokens > 0) " · ${stats.tokens} tok" else ""),
                        style = MaterialTheme.typography.labelSmall,
                        color = semantic.importantAccent,
                    )
                }
            }
        }
    }
}

@Composable
private fun LiveThinkingCard(text: String, sinceMs: Long?) {
    var expanded by remember { mutableStateOf(false) }
    var elapsed by remember(sinceMs) { mutableLongStateOf(0L) }
    LaunchedEffect(sinceMs) {
        if (sinceMs == null) return@LaunchedEffect
        while (true) {
            elapsed = (System.currentTimeMillis() - sinceMs).coerceAtLeast(0L)
            delay(1000L)
        }
    }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.7f),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.Psychology, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                Text(
                    text = "正在思考" + if (elapsed > 0) " · ${formatDuration(elapsed)}" else "",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
            }
            ThinkingShimmerBar()
            if (expanded && text.isNotBlank()) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun ThinkingBlockRow(ev: StreamEvent) {
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded },
    ) {
        Column(Modifier.padding(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Psychology, contentDescription = null, modifier = Modifier.size(14.dp), tint = LocalSemanticColors.current.importantAccent)
                Spacer(Modifier.width(6.dp))
                Text(
                    text = buildString {
                        append("思考")
                        ev.durationMs?.let { append(" · ${formatDuration(it)}") }
                        ev.tokens?.let { append(" · $it tok") }
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
            }
            if (expanded && ev.content.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text = ev.content,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun ToolCallCard(ev: StreamEvent, onOpenFile: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val name = StreamMerger.toolNameOf(ev) ?: "Tool"
    val summary = StreamMerger.toolSummaryOf(ev)
    val isError = ev.toolResultIsError || ev.isError
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (isError) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f)
        else MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f), RoundedCornerShape(10.dp))
            .clickable { expanded = !expanded },
    ) {
        Column(Modifier.padding(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(
                    if (isError) Icons.Rounded.ErrorOutline else Icons.Rounded.Code,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                )
                Text(name, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                if (summary.isNotEmpty()) {
                    Text(
                        text = summary,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                ev.durationMs?.let {
                    Text(formatDuration(it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (expanded) {
                ev.toolInput?.filePath?.let { fp ->
                    Text(
                        text = fp,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(top = 6.dp).clickable { onOpenFile(fp) },
                    )
                }
                val result = ev.toolResult ?: ev.content
                if (result.isNotBlank()) {
                    Box(
                        modifier = Modifier
                            .padding(top = 6.dp)
                            .fillMaxWidth()
                            .heightIn(max = 200.dp)
                            .background(LocalSemanticColors.current.codeBackground, RoundedCornerShape(8.dp))
                            .horizontalScroll(rememberScrollState())
                            .padding(8.dp),
                    ) {
                        Text(
                            text = result.take(4000),
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SubAgentCard(
    ev: StreamEvent,
    onLoad: () -> Unit,
    onCancel: () -> Unit,
) {
    val sa = ev.subagent ?: return
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.45f),
        modifier = Modifier
            .fillMaxWidth()
            .clickable {
                expanded = !expanded
                if (expanded && sa.events == null) onLoad()
            },
    ) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Rounded.SmartToy, contentDescription = null, modifier = Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
                Text(
                    text = sa.description.ifBlank { sa.agentType ?: "子任务" },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (sa.status == "running") {
                    TextButton(onClick = onCancel, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) {
                        Text("停止", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
                    }
                } else if (sa.status != null) {
                    Text(sa.status, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (expanded) {
                sa.summary?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                sa.events?.takeLast(12)?.forEach { inner ->
                    Text(
                        text = "• ${StreamMerger.toolNameOf(inner) ?: inner.kind}: ${inner.content.take(120)}",
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun NoticeEventCard(ev: StreamEvent) {
    val semantic = LocalSemanticColors.current
    val (bg, fg, icon) = when (ev.level) {
        NoticeLevel.ERROR -> Triple(MaterialTheme.colorScheme.errorContainer, MaterialTheme.colorScheme.onErrorContainer, Icons.Rounded.ErrorOutline)
        NoticeLevel.WARNING -> Triple(semantic.warningBg, semantic.warningAccent, Icons.Rounded.WarningAmber)
        else -> Triple(semantic.noteBg, semantic.noteAccent, Icons.Rounded.Info)
    }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = bg,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(15.dp), tint = fg)
            Text(ev.content, style = MaterialTheme.typography.bodySmall, color = fg)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChatComposer(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    draft: String,
    attachments: List<PendingAttachment>,
    quotedMessage: ChatMessage?,
    sending: Boolean,
    onDraftChange: (String) -> Unit,
    onClearQuote: () -> Unit,
    onPickImages: () -> Unit,
    onRemoveAttachment: (PendingAttachment) -> Unit,
    onSend: () -> Unit,
    onSteer: () -> Unit,
    onStop: () -> Unit,
) {
    val busy = workspace.isBusy
    val hasContent = draft.isNotBlank() || attachments.isNotEmpty()
    val showSlash = draft.startsWith("/") && ' ' !in draft && state.commands.isNotEmpty()
    val showMention = draft.endsWith("@") && workspace.agents.size > 1
    val buttonMode = when {
        sending -> ComposerActionMode.DISABLED
        busy && hasContent -> ComposerActionMode.STEER
        busy -> ComposerActionMode.STOP
        hasContent -> ComposerActionMode.SEND
        else -> ComposerActionMode.DISABLED
    }

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        tonalElevation = 2.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Slash command quick suggestions
            AnimatedVisibility(visible = showSlash) {
                val query = draft.removePrefix("/").lowercase()
                val matches = remember(query, state.commands) {
                    state.commands.filter { it.name.lowercase().startsWith(query) }.take(6)
                }
                if (matches.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(matches, key = { it.name }) { cmd ->
                            SuggestionChip(
                                onClick = { onDraftChange("/${cmd.name} ") },
                                label = { Text("/${cmd.name}", style = MaterialTheme.typography.labelMedium) },
                            )
                        }
                    }
                }
            }

            // @ mention chips
            AnimatedVisibility(visible = showMention) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    workspace.agents.forEach { agent ->
                        AssistChip(
                            onClick = { onDraftChange(draft + agent.name + " ") },
                            label = { Text("@${agent.name}") },
                        )
                    }
                }
            }

            // Quoted message preview strip
            AnimatedVisibility(visible = quotedMessage != null) {
                quotedMessage?.let { qm ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.FormatQuote, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = qm.content.replace('\n', ' '),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(onClick = onClearQuote, modifier = Modifier.size(24.dp)) {
                                Icon(Icons.Rounded.Close, contentDescription = "取消引用", modifier = Modifier.size(14.dp))
                            }
                        }
                    }
                }
            }

            // Attachment preview chips
            AnimatedVisibility(visible = attachments.isNotEmpty()) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(attachments, key = { it.uri.toString() }) { att ->
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        ) {
                            Row(
                                modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = att.name,
                                    style = MaterialTheme.typography.labelSmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 140.dp),
                                )
                                IconButton(onClick = { onRemoveAttachment(att) }, modifier = Modifier.size(22.dp)) {
                                    Icon(Icons.Rounded.Close, contentDescription = "移除附件", modifier = Modifier.size(14.dp))
                                }
                            }
                        }
                    }
                }
            }

            // Rounded M3 expressive composer capsule
            Surface(
                shape = RoundedCornerShape(26.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    if (!workspace.task) {
                        IconButton(onClick = onPickImages, modifier = Modifier.size(40.dp)) {
                            Icon(
                                Icons.Rounded.AddPhotoAlternate,
                                contentDescription = "添加图片",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else {
                        Spacer(Modifier.width(10.dp))
                    }
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 40.dp, max = 140.dp)
                            .padding(vertical = 8.dp, horizontal = 4.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (draft.isEmpty()) {
                            Text(
                                text = if (busy) "输入内容可实时插话…" else "发消息，输入 / 使用命令",
                                style = MaterialTheme.typography.bodyLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                            )
                        }
                        BasicTextField(
                            value = draft,
                            onValueChange = onDraftChange,
                            textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                            maxLines = 6,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Spacer(Modifier.width(4.dp))
                    MorphingComposerButton(
                        mode = buttonMode,
                        onSend = onSend,
                        onSteer = onSteer,
                        onStop = onStop,
                    )
                }
            }
        }
    }
}

private fun resolveDisplayName(context: android.content.Context, uri: Uri): String? = runCatching {
    context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
    }
}.getOrNull()

private fun formatTime(timestampMs: Long): String =
    SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(timestampMs))

private fun formatDuration(ms: Long): String = when {
    ms < 1000L -> "${ms}ms"
    ms < 60_000L -> "${ms / 1000}s"
    else -> "${ms / 60_000}m ${(ms % 60_000) / 1000}s"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MessageActionSheet(
    message: ChatMessage,
    agents: List<AgentInfo>,
    onCopy: () -> Unit,
    onQuote: () -> Unit,
    onForward: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(modifier = Modifier.fillMaxWidth().padding(bottom = 20.dp)) {
            ListItem(
                modifier = Modifier.clickable { onCopy(); onDismiss() },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                leadingContent = { Icon(Icons.Rounded.ContentCopy, contentDescription = null) },
                headlineContent = { Text("复制 Markdown 原文") },
            )
            ListItem(
                modifier = Modifier.clickable { onQuote(); onDismiss() },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                leadingContent = { Icon(Icons.Rounded.FormatQuote, contentDescription = null) },
                headlineContent = { Text("引用并回复") },
            )
            val targets = agents.filter { it.id != message.agentId }
            if (targets.isNotEmpty()) {
                HorizontalDivider(modifier = Modifier.padding(vertical = 6.dp))
                Text(
                    text = "转发给其他 Agent",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
                targets.forEach { ag ->
                    ListItem(
                        modifier = Modifier.clickable { onForward(ag.id); onDismiss() },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        leadingContent = { Icon(Icons.AutoMirrored.Rounded.Forward, contentDescription = null) },
                        headlineContent = { Text(ag.name) },
                        supportingContent = { Text(ag.model.substringAfterLast('/')) },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ManageAgentsSheet(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    onAddAgent: (name: String, model: String, avatar: String, color: String, effort: String?) -> Unit,
    onRemoveAgent: (String) -> Unit,
    onClearContext: (String) -> Unit,
    onCancelWakeup: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val host = state.hostById(workspace.hostId)
    val models = remember(host, state.models) { host?.availableModels(state.models) ?: state.models }
    var adding by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(state.presets.firstOrNull()?.name ?: "Helper") }
    var modelId by remember(models) { mutableStateOf(models.firstOrNull()?.id.orEmpty()) }
    var effort by remember(modelId) { mutableStateOf(models.firstOrNull { it.id == modelId }?.defaultEffort) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("会话 Agents (${workspace.agents.size})", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                if (!workspace.task) {
                    FilledTonalButton(onClick = { adding = !adding }) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(if (adding) "收起" else "添加")
                    }
                }
            }
            workspace.agents.forEach { ag ->
                Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
                    Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        BloomAgentOrb(ag.avatar, parseHexColor(ag.color, MaterialTheme.colorScheme.primary), ag.state, size = 32.dp)
                        Column(Modifier.weight(1f)) {
                            Text(ag.name + if (ag.isDefault) " · 默认" else "", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                            Text(ag.model.substringAfterLast('/') + (ag.effort?.let { " · $it" } ?: ""), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        ag.wake?.let {
                            TextButton(onClick = { onCancelWakeup(ag.id) }) { Text("取消唤醒", style = MaterialTheme.typography.labelSmall) }
                        }
                        TextButton(onClick = { onClearContext(ag.id) }) { Text("清上下文", style = MaterialTheme.typography.labelSmall) }
                        if (!ag.isDefault && workspace.agents.size > 1) {
                            IconButton(onClick = { onRemoveAgent(ag.id) }) {
                                Icon(Icons.Rounded.Delete, contentDescription = "移除", tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
            AnimatedVisibility(visible = adding) {
                Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            models.take(10).forEach { m ->
                                FilterChip(selected = modelId == m.id, onClick = { modelId = m.id }, label = { Text(m.label) })
                            }
                        }
                        Button(
                            enabled = name.isNotBlank() && modelId.isNotBlank(),
                            onClick = {
                                val preset = state.presets.firstOrNull { it.name == name } ?: state.presets.firstOrNull()
                                onAddAgent(name.trim(), modelId, preset?.avatar ?: "✦", preset?.color ?: "#8ab4f8", effort)
                                adding = false
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("添加到会话") }
                    }
                }
            }
        }
    }
}
