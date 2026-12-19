package com.arteam.node.ui.screens.chat.components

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
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.NoticeLevel
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.logic.StreamMerger
import com.arteam.node.ui.components.BloomActivityGlyph
import com.arteam.node.ui.components.BloomMarkIcon
import com.arteam.node.ui.components.BloomModelMeter
import com.arteam.node.ui.components.BloomPhase
import com.arteam.node.ui.components.BloomSprite
import com.arteam.node.ui.components.MarkdownImageCard
import com.arteam.node.ui.components.MarkdownView
import com.arteam.node.ui.components.StreamingCursor
import com.arteam.node.ui.components.ThinkingShimmerBar
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.components.resolveBloomPhase
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.StatusPill
import com.arteam.node.ui.theme.bloomPressScale
import com.arteam.node.ui.theme.bloomSplicedShape
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

/**
 * Exact Bloom Start stage (`webview/src/themes/bloom/start.css`):
 * Clover mark + two spliced `24/24/7/7` and `7/7/24/24` entry cards with `46dp` `--sel` circles.
 */
@Composable
internal fun StartEmptyStage(
    connected: Boolean,
    onNewChat: () -> Unit,
    onNewProject: () -> Unit,
    onOpenDrawer: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(bloom.bg)
            .padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        BloomMarkIcon(size = 56.dp, tint = bloom.accent)
        Spacer(Modifier.height(16.dp))
        Text(
            text = "Arteam",
            fontSize = 26.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.4).sp,
            color = bloom.ink,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = if (connected) "选择已有会话，或直接开启一个新任务" else "正在连接 Center…",
            style = MaterialTheme.typography.bodyMedium,
            color = bloom.dim,
        )
        Spacer(Modifier.height(28.dp))
        Column(
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            BloomStartEntryCard(
                shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp, bottomStart = 7.dp, bottomEnd = 7.dp),
                icon = Icons.Rounded.ChatBubbleOutline,
                title = "新建对话",
                subtitle = "快速提问或让任意在线设备执行任务",
                onClick = onNewChat,
            )
            BloomStartEntryCard(
                shape = RoundedCornerShape(topStart = 7.dp, topEnd = 7.dp, bottomStart = 24.dp, bottomEnd = 24.dp),
                icon = Icons.Rounded.CreateNewFolder,
                title = "新建项目",
                subtitle = "绑定代码仓库、任务看板与多 Agent 协作",
                onClick = onNewProject,
            )
        }
        Spacer(Modifier.height(16.dp))
        Surface(
            onClick = onOpenDrawer,
            shape = CircleShape,
            color = bloom.soft,
        ) {
            Text(
                text = "浏览侧栏会话",
                style = MaterialTheme.typography.labelLarge,
                color = bloom.dim,
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            )
        }
    }
}

@Composable
private fun BloomStartEntryCard(
    shape: RoundedCornerShape,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val interaction = remember { MutableInteractionSource() }
    Surface(
        onClick = onClick,
        interactionSource = interaction,
        shape = shape,
        color = bloom.pane,
        modifier = Modifier
            .fillMaxWidth()
            .bloomPressScale(interaction, pressedScale = 0.97f),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(CircleShape)
                    .background(bloom.sel),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = bloom.selink, modifier = Modifier.size(22.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
            }
        }
    }
}

/**
 * Exact Bloom User Bubble & Handoff Card (`webview/src/themes/bloom/styles.css`):
 * - Regular user message: right-aligned `25/25/25/7dp` (`bottomEndRadius` morphs 7dp -> 24dp during left swipe!)
 *   in `bloom.sel` / `bloom.selink`, press morphs scale `0.98f` & radius `16dp`, timestamp right-aligned below.
 * - Handoff (`from != null`): left-aligned full-width `8/23/23/23dp` soft card with `from.name` in `bloom.strong`.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun UserMessageBubble(
    message: ChatMessage,
    imageLoader: ImageLoader,
    onCancelQueued: () -> Unit,
    onDownloadUrl: (String, String?) -> Unit,
    onCopied: () -> Unit,
    onLongPressActions: () -> Unit,
    bottomEndRadius: Dp = 7.dp,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val holdScale by animateFloatAsState(
        targetValue = if (pressed) 0.98f else 1f,
        animationSpec = if (pressed) tween(100) else tween(320, easing = BloomEase),
        label = "msg_hold_scale",
    )

    if (message.from != null) {
        val handoffShape = RoundedCornerShape(topStart = 8.dp, topEnd = 23.dp, bottomStart = 23.dp, bottomEnd = 23.dp)
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .graphicsLayer { scaleX = holdScale; scaleY = holdScale }
                .clip(handoffShape)
                .combinedClickable(
                    interactionSource = interaction,
                    indication = null,
                    onClick = {},
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        onLongPressActions()
                    },
                ),
            shape = handoffShape,
            color = bloom.soft,
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = message.from.name,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.strong,
                    )
                    if (message.timestamp > 0L) {
                        Text(formatTime(message.timestamp), style = MaterialTheme.typography.labelSmall, color = bloom.mute)
                    }
                }
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
                if (message.content.isNotEmpty()) {
                    Text(
                        text = message.content,
                        style = MaterialTheme.typography.bodyLarge,
                        color = bloom.ink,
                    )
                }
            }
        }
        return
    }

    val outerCorner by animateDpAsState(
        targetValue = if (pressed) 16.dp else 25.dp,
        animationSpec = if (pressed) tween(90) else tween(320, easing = BloomEase),
        label = "bubble_corner",
    )
    val tailCorner by animateDpAsState(
        targetValue = if (pressed) 16.dp else bottomEndRadius,
        animationSpec = if (pressed) tween(90) else tween(260, easing = BloomEase),
        label = "bubble_tail",
    )
    val bubbleShape = RoundedCornerShape(
        topStart = outerCorner,
        topEnd = outerCorner,
        bottomStart = outerCorner,
        bottomEnd = tailCorner,
    )

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.End,
    ) {
        Surface(
            modifier = Modifier
                .widthIn(max = 316.dp)
                .graphicsLayer { scaleX = holdScale; scaleY = holdScale }
                .clip(bubbleShape)
                .combinedClickable(
                    interactionSource = interaction,
                    indication = null,
                    onClick = {},
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        onLongPressActions()
                    },
                ),
            shape = bubbleShape,
            color = bloom.sel,
            contentColor = bloom.selink,
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 17.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
                if (message.content.isNotEmpty()) {
                    Text(
                        text = message.content,
                        style = MaterialTheme.typography.bodyLarge,
                        color = bloom.selink,
                    )
                }
                if (message.status == MessageStatus.QUEUED || message.steering) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Rounded.Schedule, contentDescription = null, modifier = Modifier.size(13.dp), tint = bloom.selink)
                        Text(
                            text = if (message.steering) "实时插话中" else "排队等待中",
                            style = MaterialTheme.typography.labelSmall,
                            color = bloom.selink.copy(alpha = 0.85f),
                        )
                        if (message.status == MessageStatus.QUEUED && !message.steering) {
                            Text(
                                text = "撤回",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = bloom.error,
                                modifier = Modifier.clickable(onClick = onCancelQueued),
                            )
                        }
                    }
                }
            }
        }
        if (message.timestamp > 0L) {
            Text(
                text = formatTime(message.timestamp),
                fontSize = 11.sp,
                color = bloom.dim,
                modifier = Modifier.padding(top = 4.dp, end = 6.dp),
            )
        }
    }
}

/**
 * Exact Bloom System Banner (`20dp` rounded soft container).
 */
@Composable
internal fun SystemMessageBanner(message: ChatMessage) {
    val bloom = LocalBloomColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = bloom.soft,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Rounded.Info, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.dim)
            Text(
                text = message.content,
                style = MaterialTheme.typography.bodySmall,
                color = bloom.dim,
            )
        }
    }
}

/**
 * Exact Bloom Agent Reply (`webview/src/themes/bloom/styles.css`):
 * - Drawn DIRECTLY on the `--pane` sheet (NO heavy card box around the body!).
 * - Header: `38dp` live `BloomSprite` + bold author + inline `BloomModelMeter` + timestamp + subtle actions.
 * - StepGroup: collapsed `24dp` `--soft` pill -> expands to `22dp` accent-tinted container with spliced `7dp`/`17dp` inner rows.
 */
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
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val semantic = LocalSemanticColors.current
    val streaming = message.status == MessageStatus.STREAMING
    val spritePhase = remember(agent?.state, agent?.activity, message.status, message.liveThinking, message.events.size) {
        resolveBloomPhase(agent, message)
    }
    var stepsExpanded by remember(message.id) { mutableStateOf(false) }

    val toolAndThoughtEvents = remember(message.events) {
        message.events.filter { it.kind in setOf("thinking", "tool_use", "subagent_start", "retry", "notice") }
    }
    val stepItems = remember(toolAndThoughtEvents) {
        toolAndThoughtEvents.filter { it.kind in setOf("thinking", "tool_use", "subagent_start") }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(if (compact) 6.dp else 8.dp),
    ) {
        // Header row: 38dp BloomSprite + bold name + BloomModelMeter + time + subtle action buttons
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BloomSprite(
                agentName = agent?.name ?: "Agent",
                avatar = agent?.avatar,
                phase = spritePhase,
                size = 36.dp,
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text(
                        text = agent?.name ?: "Agent",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = bloom.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (message.timestamp > 0L) {
                        Text(
                            text = formatTime(message.timestamp),
                            fontSize = 11.5.sp,
                            color = bloom.mute,
                        )
                    }
                }
                BloomModelMeter(
                    model = message.model ?: agent?.model,
                    contextUsed = agent?.context?.tokens,
                    contextWindow = agent?.context?.window,
                )
            }
            if (message.content.isNotBlank()) {
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    IconButton(
                        onClick = {
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            copyToClipboard(context, "回复", message.content)
                            onCopied()
                        },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(Icons.Rounded.ContentCopy, contentDescription = "复制", tint = bloom.dim, modifier = Modifier.size(15.dp))
                    }
                    IconButton(
                        onClick = onLongPressActions,
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(Icons.Rounded.MoreHoriz, contentDescription = "更多", tint = bloom.dim, modifier = Modifier.size(17.dp))
                    }
                }
            }
        }

        // Live thinking indicator
        if (message.liveThinking != null) {
            LiveThinkingCard(message.liveThinking, message.liveThinkingSince)
        }

        // Inline retries / notices (20dp Bloom banners)
        val banners = remember(toolAndThoughtEvents) {
            toolAndThoughtEvents.filter { it.kind == "retry" || it.kind == "notice" }
        }
        if (banners.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                banners.forEachIndexed { idx, ev ->
                    NoticeEventCard(ev, shape = bloomSplicedShape(idx, banners.size, outer = 20.dp, inner = 6.dp))
                }
            }
        }

        // Bloom StepGroup: collapsed 24dp --soft pill -> expanded 22dp accent-tinted container with spliced rows
        if (stepItems.isNotEmpty() || message.isSummary) {
            val toolCount = stepItems.count { it.kind == "tool_use" }
            val subCount = stepItems.count { it.kind == "subagent_start" }
            val thinkCount = stepItems.count { it.kind == "thinking" }
            val label = buildList {
                if (thinkCount > 0) add("思考 $thinkCount")
                if (toolCount > 0) add("工具 $toolCount")
                if (subCount > 0) add("子任务 $subCount")
                if (isEmpty() && message.isSummary) add("展开执行过程")
            }.joinToString(" · ")

            val chevronDeg by animateFloatAsState(
                targetValue = if (stepsExpanded) 180f else 0f,
                animationSpec = tween(260, easing = BloomEase),
                label = "step_chevron",
            )
            val groupBg = if (stepsExpanded) bloom.mix(bloom.accent, bloom.pane, 0.09f) else bloom.soft
            val groupShape = RoundedCornerShape(if (stepsExpanded) 22.dp else 24.dp)

            Surface(
                shape = groupShape,
                color = groupBg,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(if (stepsExpanded) 6.dp else 0.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 42.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .clickable {
                                stepsExpanded = !stepsExpanded
                                if (stepsExpanded && message.isSummary) onLoadDetails()
                            }
                            .padding(horizontal = if (stepsExpanded) 10.dp else 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (streaming && spritePhase != BloomPhase.IDLE) {
                            BloomActivityGlyph(phase = spritePhase, size = 18.dp, tint = bloom.accent)
                        } else {
                            Icon(Icons.Rounded.Code, contentDescription = null, tint = bloom.dim, modifier = Modifier.size(16.dp))
                        }
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Medium,
                            color = if (stepsExpanded) bloom.strong else bloom.dim,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(
                            Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = bloom.dim,
                            modifier = Modifier.size(18.dp).rotate(chevronDeg),
                        )
                    }
                    AnimatedVisibility(
                        visible = stepsExpanded,
                        enter = expandVertically(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                        exit = shrinkVertically(tween(200)) + fadeOut(tween(140)),
                    ) {
                        Column(
                            modifier = Modifier.padding(top = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            stepItems.forEachIndexed { idx, ev ->
                                val rowShape = if (idx == stepItems.lastIndex) {
                                    RoundedCornerShape(topStart = 7.dp, topEnd = 7.dp, bottomStart = 17.dp, bottomEnd = 17.dp)
                                } else {
                                    RoundedCornerShape(7.dp)
                                }
                                when (ev.kind) {
                                    "thinking" -> ThinkingBlockRow(ev, rowShape)
                                    "tool_use" -> ToolCallCard(ev, onOpenFile, rowShape)
                                    "subagent_start" -> SubAgentCard(
                                        ev = ev,
                                        shape = rowShape,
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

        // Main Markdown reply body — drawn DIRECTLY on `--pane` (cardless, clean, airy like Web Bloom!)
        if (message.content.isNotEmpty()) {
            if (message.status == MessageStatus.ERROR) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp),
                    color = bloom.mix(bloom.error, bloom.pane, 0.12f),
                ) {
                    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                        MarkdownView(
                            markdown = message.content,
                            imageLoader = imageLoader,
                            onOpenFile = onOpenFile,
                            onDownloadUrl = onDownloadUrl,
                        )
                    }
                }
            } else {
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp)) {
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
            ThinkingShimmerBar(modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp))
        }

        // Subtle completion footer
        if (!streaming && (message.thinking != null || message.status == MessageStatus.ERROR)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(top = 2.dp),
            ) {
                if (message.status == MessageStatus.ERROR) {
                    StatusPill("异常结束", bloom.mix(bloom.error, bloom.pane, 0.15f), bloom.error)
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
    val bloom = LocalBloomColors.current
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
        shape = RoundedCornerShape(22.dp),
        color = bloom.mix(bloom.accent, bloom.pane, 0.08f),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(22.dp))
            .clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BloomActivityGlyph(phase = BloomPhase.THINKING, size = 18.dp, tint = bloom.accent)
                Text(
                    text = "正在思考" + if (elapsed > 0) " · ${formatDuration(elapsed)}" else "",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.strong,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    tint = bloom.dim,
                    modifier = Modifier.size(16.dp).rotate(if (expanded) 180f else 0f),
                )
            }
            ThinkingShimmerBar()
            if (expanded && text.isNotBlank()) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodySmall,
                    color = bloom.dim,
                )
            }
        }
    }
}

@Composable
internal fun ThinkingBlockRow(ev: StreamEvent, shape: RoundedCornerShape = RoundedCornerShape(10.dp)) {
    val bloom = LocalBloomColors.current
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = shape,
        color = bloom.mix(bloom.accent, bloom.pane, 0.03f),
        modifier = Modifier.fillMaxWidth().clip(shape).clickable { expanded = !expanded },
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Psychology, contentDescription = null, modifier = Modifier.size(14.dp), tint = bloom.accent)
                Spacer(Modifier.width(7.dp))
                Text(
                    text = buildString {
                        append("思考")
                        ev.durationMs?.let { append(" · ${formatDuration(it)}") }
                        ev.tokens?.let { append(" · $it tok") }
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = bloom.dim,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    tint = bloom.dim,
                    modifier = Modifier.size(16.dp).rotate(if (expanded) 180f else 0f),
                )
            }
            if (expanded && ev.content.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text = ev.content,
                    style = MaterialTheme.typography.bodySmall,
                    color = bloom.dim,
                )
            }
        }
    }
}

@Composable
internal fun ToolCallCard(
    ev: StreamEvent,
    onOpenFile: (String) -> Unit,
    shape: RoundedCornerShape = RoundedCornerShape(10.dp),
) {
    val bloom = LocalBloomColors.current
    var expanded by remember { mutableStateOf(false) }
    val name = StreamMerger.toolNameOf(ev) ?: "Tool"
    val summary = StreamMerger.toolSummaryOf(ev)
    val isError = ev.toolResultIsError || ev.isError
    Surface(
        shape = shape,
        color = if (isError) bloom.mix(bloom.error, bloom.pane, 0.14f) else bloom.mix(bloom.accent, bloom.pane, 0.03f),
        modifier = Modifier.fillMaxWidth().clip(shape).clickable { expanded = !expanded },
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Icon(
                    if (isError) Icons.Rounded.ErrorOutline else Icons.Rounded.Code,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = if (isError) bloom.error else bloom.accent,
                )
                Text(name, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = bloom.ink)
                if (summary.isNotEmpty()) {
                    Text(
                        text = summary,
                        style = MaterialTheme.typography.labelSmall,
                        color = bloom.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                ev.durationMs?.let {
                    Text(formatDuration(it), style = MaterialTheme.typography.labelSmall, color = bloom.mute)
                }
            }
            if (expanded) {
                ev.toolInput?.filePath?.let { fp ->
                    Text(
                        text = fp,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = bloom.accent,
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
                            .background(bloom.soft, RoundedCornerShape(12.dp))
                            .horizontalScroll(rememberScrollState())
                            .padding(10.dp),
                    ) {
                        Text(
                            text = result.take(4000),
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            color = if (isError) bloom.error else bloom.ink,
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
    shape: RoundedCornerShape = RoundedCornerShape(10.dp),
) {
    val bloom = LocalBloomColors.current
    val sa = ev.subagent ?: return
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = shape,
        color = bloom.mix(bloom.accent, bloom.pane, 0.06f),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .clickable {
                expanded = !expanded
                if (expanded && sa.events == null) onLoad()
            },
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Icon(Icons.Rounded.SmartToy, contentDescription = null, modifier = Modifier.size(14.dp), tint = bloom.accent)
                Text(
                    text = sa.description.ifBlank { sa.agentType ?: "子任务" },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = bloom.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (sa.status == "running") {
                    TextButton(onClick = onCancel, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) {
                        Text("停止", style = MaterialTheme.typography.labelSmall, color = bloom.error)
                    }
                } else if (sa.status != null) {
                    Text(sa.status, style = MaterialTheme.typography.labelSmall, color = bloom.mute)
                }
            }
            if (expanded) {
                sa.summary?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                }
                sa.events?.takeLast(12)?.forEach { inner ->
                    Text(
                        text = "• ${StreamMerger.toolNameOf(inner) ?: inner.kind}: ${inner.content.take(120)}",
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = bloom.dim,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
internal fun NoticeEventCard(
    ev: StreamEvent,
    shape: RoundedCornerShape = RoundedCornerShape(20.dp),
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    val (bg, fg, icon) = when (ev.level) {
        NoticeLevel.ERROR -> Triple(bloom.mix(bloom.error, bloom.pane, 0.14f), bloom.error, Icons.Rounded.ErrorOutline)
        NoticeLevel.WARNING -> Triple(semantic.warningBg, semantic.warningAccent, Icons.Rounded.WarningAmber)
        else -> Triple(bloom.soft, bloom.dim, Icons.Rounded.Info)
    }
    Surface(
        shape = shape,
        color = bg,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(15.dp), tint = fg)
            Text(ev.content, style = MaterialTheme.typography.bodySmall, color = fg)
        }
    }
}

internal fun formatTime(tsMs: Long): String {
    if (tsMs <= 0L) return ""
    return runCatching { SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(tsMs)) }.getOrDefault("")
}

internal fun formatDate(tsMs: Long): String {
    if (tsMs <= 0L) return ""
    return runCatching { SimpleDateFormat("M/d HH:mm", Locale.getDefault()).format(Date(tsMs)) }.getOrDefault("")
}

internal fun formatDuration(ms: Long): String {
    val sec = ms / 1000L
    return when {
        sec < 60L -> "${sec}s"
        sec < 3600L -> "${sec / 60}m${sec % 60}s"
        else -> "${sec / 3600}h${(sec % 3600) / 60}m"
    }
}
