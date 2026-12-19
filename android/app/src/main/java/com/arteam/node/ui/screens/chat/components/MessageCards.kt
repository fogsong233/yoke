package com.arteam.node.ui.screens.chat.components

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
import com.arteam.node.ui.screens.chat.PendingAttachment

@Composable
internal fun StartEmptyStage(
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
internal fun UserMessageBubble(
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
internal fun SystemMessageBanner(message: ChatMessage) {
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
internal fun AgentMessageCard(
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
internal fun LiveThinkingCard(text: String, sinceMs: Long?) {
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
internal fun ThinkingBlockRow(ev: StreamEvent) {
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
internal fun ToolCallCard(ev: StreamEvent, onOpenFile: (String) -> Unit) {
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
internal fun SubAgentCard(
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
internal fun NoticeEventCard(ev: StreamEvent) {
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

