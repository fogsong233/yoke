package com.arteam.node.ui.screens.chat.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.ForwardRef
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.data.model.StreamEvent
import com.arteam.node.logic.StreamMerger
import com.arteam.node.logic.TimelineBlock
import com.arteam.node.logic.TimelineEngine
import com.arteam.node.logic.markdown.FileRefMatcher
import com.arteam.node.logic.markdown.MdBlock
import com.arteam.node.ui.components.BloomActivityGlyph
import com.arteam.node.ui.components.BloomArtIcon
import com.arteam.node.ui.components.BloomCodeBlockCard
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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

private val MENTION_PREFIX_REGEX = Regex("^@(\\S+)(\\s+|$)")

/**
 * Exact Bloom Start stage (`start.css` + `Art.tsx` duotone `mark`, `conversation`, `project`).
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
        BloomArtIcon("mark", size = 56.dp, tint = bloom.accent)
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
                shape = BloomShape(topStart = 24.dp, topEnd = 24.dp, bottomStart = 7.dp, bottomEnd = 7.dp),
                iconName = "conversation",
                title = "New conversation",
                subtitle = "快速提问或让任意在线设备执行任务",
                onClick = onNewChat,
            )
            BloomStartEntryCard(
                shape = BloomShape(topStart = 7.dp, topEnd = 7.dp, bottomStart = 24.dp, bottomEnd = 24.dp),
                iconName = "project",
                title = "New project",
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
                text = "Workspaces",
                style = MaterialTheme.typography.labelLarge,
                color = bloom.dim,
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            )
        }
    }
}

@Composable
internal fun BloomStartEntryCard(
    shape: androidx.compose.ui.graphics.Shape,
    iconName: String,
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
                BloomArtIcon(iconName, size = 22.dp, tint = bloom.selink)
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
            }
        }
    }
}

@Composable
private fun ForwardQuoteBar(ref: ForwardRef, onSelSurface: Boolean) {
    val bloom = LocalBloomColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .width(3.dp)
                .height(30.dp)
                .clip(CircleShape)
                .background(if (onSelSurface) bloom.accent else bloom.strong),
        )
        Spacer(Modifier.width(9.dp))
        Column(Modifier.weight(1f)) {
            if (ref.fromAgent.isNotBlank()) {
                Text(
                    text = ref.fromAgent,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (onSelSurface) bloom.strong else bloom.accent,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                text = ref.preview,
                fontSize = 12.sp,
                color = if (onSelSurface) bloom.selink.copy(alpha = 0.82f) else bloom.dim,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * Exact Bloom User Bubble & Handoff Card (`styles.css` + `messages.tsx` + `sent.css`):
 * - Regular user message: right-aligned `25/25/25/bottomEndRadius` (`7dp -> 24dp` on left-swipe),
 *   renders `@mention` pill + Markdown, reports root coordinates for shared message transitions.
 * - Handoff (`from != null`): full-width left-aligned `8/23/23/23dp` card with clickable `originLabel`
 *   jumping to the source session + Markdown body.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun UserMessageBubble(
    message: ChatMessage,
    agents: List<AgentInfo> = emptyList(),
    imageLoader: ImageLoader,
    onCancelQueued: () -> Unit,
    onOpenFile: (String) -> Unit = {},
    onOpenWorkspace: (String) -> Unit = {},
    onDownloadUrl: (String, String?) -> Unit,
    onCopied: (String) -> Unit,
    onLongPressActions: () -> Unit,
    bottomEndRadius: Dp = 7.dp,
    authorAlpha: Float = 1f,
    highlight: Boolean = false,
    onBubbleBounds: ((Rect) -> Unit)? = null,
    bubbleModifier: Modifier = Modifier,
    sentQuery: String? = null,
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
        val from = message.from
        val handoffShape = BloomShape(topStart = 8.dp, topEnd = 23.dp, bottomStart = 23.dp, bottomEnd = 23.dp)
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
            color = bloom.mix(bloom.soft, bloom.pane, 0.73f),
            border = if (highlight) BorderStroke(2.dp, bloom.accent) else null,
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 15.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .clip(BloomShape(10.dp))
                            .clickable { onOpenWorkspace(from.workspaceId) }
                            .padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        BloomArtIcon("group", size = 19.dp, tint = bloom.strong)
                        Text(
                            text = TimelineEngine.originLabel(from),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = bloom.strong,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (message.timestamp > 0L) {
                        Spacer(Modifier.width(8.dp))
                        Text(formatTime(message.timestamp), style = MaterialTheme.typography.labelSmall, color = bloom.mute)
                    }
                }
                message.forwardRef?.let { ForwardQuoteBar(it, onSelSurface = false) }
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
                if (message.content.isNotEmpty()) {
                    CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                        MarkdownView(
                            markdown = message.content,
                            imageLoader = imageLoader,
                            onOpenFile = onOpenFile,
                            onDownloadUrl = onDownloadUrl,
                            onHoldCopy = onCopied,
                        )
                    }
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
    val tailCorner = if (pressed) 16.dp else bottomEndRadius
    val bubbleShape = BloomShape(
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
            modifier = bubbleModifier
                .then(if (sentQuery == null) Modifier.widthIn(max = 316.dp) else Modifier.fillMaxWidth())
                .onGloballyPositioned { coords ->
                    val origin = coords.positionInRoot()
                    onBubbleBounds?.invoke(Rect(origin.x, origin.y,
                        origin.x + coords.size.width, origin.y + coords.size.height))
                }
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
            border = if (highlight) BorderStroke(2.dp, bloom.accent) else null,
        ) {
            Column(
                modifier = Modifier.wrapContentWidth(Alignment.Start).widthIn(max = 316.dp).padding(horizontal = 17.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                message.forwardRef?.let { ForwardQuoteBar(it, onSelSurface = true) }
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
                if (message.content.isNotEmpty()) {
                    if (!sentQuery.isNullOrBlank()) {
                        Text(highlightMatch(message.content, sentQuery, bloom.accent, bloom.on),
                            style = MaterialTheme.typography.bodyLarge, color = bloom.selink)
                    } else UserMentionAndMarkdown(
                        content = message.content,
                        agents = agents,
                        imageLoader = imageLoader,
                        onOpenFile = onOpenFile,
                        onDownloadUrl = onDownloadUrl,
                        onHoldCopy = onCopied,
                    )
                }
                if (message.status == MessageStatus.QUEUED || message.steering) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        BloomArtIcon("alarm", size = 13.dp, tint = bloom.selink)
                        Text(
                            text = if (message.steering) "steering" else "queued",
                            style = MaterialTheme.typography.labelSmall,
                            color = bloom.selink.copy(alpha = 0.85f),
                        )
                        if (message.status == MessageStatus.QUEUED && !message.steering) {
                            Text(
                                text = "✕",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = bloom.error,
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .clickable(onClick = onCancelQueued)
                                    .padding(horizontal = 4.dp),
                            )
                        }
                    }
                }
            }
        }
        if (message.timestamp > 0L) {
            Row(
                modifier = Modifier
                    .padding(top = 4.dp, end = 6.dp)
                    .graphicsLayer { alpha = authorAlpha },
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (sentQuery == null) Text("You", fontSize = 11.sp, color = bloom.dim)
                Text(if (sentQuery == null) formatTime(message.timestamp) else formatDate(message.timestamp), fontSize = 11.sp, color = bloom.dim)
            }
        }
    }
}

@Composable
private fun UserMentionAndMarkdown(
    content: String,
    agents: List<AgentInfo>,
    imageLoader: ImageLoader,
    onOpenFile: (String) -> Unit,
    onDownloadUrl: (String, String?) -> Unit,
    onHoldCopy: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val match = remember(content) { MENTION_PREFIX_REGEX.find(content) }
    val mentionName = match?.groupValues?.get(1)
    val rest = if (match != null) content.substring(match.range.last + 1) else content
    val mentionedAgent = remember(mentionName, agents) {
        if (mentionName != null) agents.find { it.name == mentionName } else null
    }

    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        if (mentionName != null) {
            val pillBg = mentionedAgent?.color?.let { raw ->
                runCatching { Color(android.graphics.Color.parseColor(raw)) }.getOrNull()
            } ?: bloom.accent
            Surface(shape = CircleShape, color = pillBg) {
                Text(
                    text = "@$mentionName",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 2.dp),
                )
            }
        }
        if (rest.isNotEmpty()) {
            CompositionLocalProvider(LocalContentColor provides bloom.selink) {
                MarkdownView(
                    markdown = rest,
                    imageLoader = imageLoader,
                    onOpenFile = onOpenFile,
                    onDownloadUrl = onDownloadUrl,
                    onHoldCopy = onHoldCopy,
                    selectable = false,
                )
            }
        }
    }
}

@Composable
internal fun SystemMessageBanner(
    message: ChatMessage,
    onOpenFile: (String) -> Unit = {},
) {
    val bloom = LocalBloomColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = BloomShape(20.dp),
        color = bloom.soft,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BloomArtIcon("info", size = 17.dp, tint = bloom.dim)
            Box(Modifier.weight(1f)) {
                CompositionLocalProvider(LocalContentColor provides bloom.dim) {
                    MarkdownView(
                        markdown = message.content,
                        onOpenFile = onOpenFile,
                        selectable = false,
                    )
                }
            }
        }
    }
}

/**
 * Exact Bloom Agent Reply (`messages.tsx` + `events.ts` + `styles.css`):
 * - Cardless on `--pane`, interleaved text & `TimelineBlock` segments by `contentOffset`
 * - `38dp` live `BloomSprite` (clickable to inspect agent) + bold author + `effort` + `⚡` + `BloomModelMeter` + time + `reply`
 * - `compact` consecutive header omits duplicate sprite/author
 * - Full `StepBox` (with `·` tool list & double-tap collapse), `EventItem` (with live timer, `Details`/`Result` pills, default-open multiline body),
 *   `SubAgentItem` (recursive timeline + counts + nested subagents), spliced `BannerItem` (folding long prompts), clickable `PanelActionItem`, and `WaitingIndicator`!
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
internal fun AgentMessageCard(
    message: ChatMessage,
    agent: AgentInfo?,
    compact: Boolean,
    imageLoader: ImageLoader,
    workspaceNameOf: (String) -> String? = { null },
    onOpenFile: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit = {},
    onOpenAgent: (String) -> Unit = {},
    onDownloadUrl: (String, String?) -> Unit,
    onLoadDetails: () -> Unit,
    onLoadSubagent: (String) -> Unit,
    onCancelSubagent: (String) -> Unit,
    onCopied: (String) -> Unit,
    onQuote: () -> Unit = {},
    onLongPressActions: () -> Unit,
    highlight: Boolean = false,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val streaming = message.status == MessageStatus.STREAMING
    val thinkingLive = streaming && message.liveThinking != null
    val spritePhase = remember(agent?.state, agent?.activity, message.status, message.liveThinking, message.events.size) {
        resolveBloomPhase(agent, message)
    }

    val (segments, liveAt) = remember(message.content, message.events, message.status, message.liveThinking) {
        TimelineEngine.segmentMessage(message)
    }
    val detailEvents = remember(message.events) {
        message.events.filter { it.kind != "text" && it.kind != "text_delta" && it.kind != "thinking_delta" }
    }
    val waitingOn = remember(streaming, agent?.activity, detailEvents) {
        if (streaming && agent?.activity.isNullOrBlank()) TimelineEngine.runningCall(detailEvents) else null
    }
    val waitedSecs = rememberElapsedSeconds(waitingOn?.startedAt)
    val activityLabel = when {
        !streaming -> null
        !agent?.activity.isNullOrBlank() -> agent?.activity
        waitingOn != null && waitedSecs >= 3L -> {
            val name = TimelineEngine.chipLabelFor(StreamMerger.toolNameOf(waitingOn) ?: "tool")
            "$name · ${formatDuration(waitedSecs * 1000L)}"
        }
        else -> null
    }
    val effectiveContext = message.context ?: agent?.context
    val modelName = message.model ?: agent?.model
    val highlightBg = if (highlight) bloom.sel.copy(alpha = 0.25f) else Color.Transparent

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(BloomShape(18.dp))
            .background(highlightBg)
            .padding(if (highlight) 8.dp else 0.dp),
        verticalArrangement = Arrangement.spacedBy(if (compact) 5.dp else 8.dp),
    ) {
        if (!compact) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(CircleShape)
                        .clickable(enabled = agent != null) { agent?.id?.let(onOpenAgent) },
                    contentAlignment = Alignment.Center,
                ) {
                    BloomSprite(
                        agentName = agent?.name ?: "Agent",
                        avatar = agent?.avatar,
                        phase = spritePhase,
                        size = 40.dp,
                    )
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Text(
                            text = agent?.name ?: "Agent",
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = (-0.2).sp,
                            color = bloom.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (message.timestamp > 0L) {
                            Text(formatTime(message.timestamp), fontSize = 11.5.sp, color = bloom.mute)
                        }
                    }
                    HeaderMetaRow(
                        model = modelName,
                        effort = message.effort,
                        fast = message.fast,
                        contextUsed = effectiveContext?.tokens,
                        contextWindow = effectiveContext?.window,
                    )
                    if (!activityLabel.isNullOrBlank()) {
                        Text(
                            text = activityLabel,
                            fontSize = 11.5.sp,
                            color = bloom.mute,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (!streaming && segments.isNotEmpty()) {
                    IconButton(onClick = onQuote, modifier = Modifier.size(32.dp)) {
                        BloomArtIcon("reply", size = 18.dp, tint = bloom.dim)
                    }
                }
            }
        } else {
            // Compact consecutive header (`messages.tsx:1303`)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                if (message.timestamp > 0L) {
                    Text(formatTime(message.timestamp), fontSize = 11.5.sp, color = bloom.mute)
                }
                Box(Modifier.weight(1f)) {
                    HeaderMetaRow(
                        model = modelName,
                        effort = message.effort,
                        fast = message.fast,
                        contextUsed = effectiveContext?.tokens,
                        contextWindow = effectiveContext?.window,
                    )
                }
                if (streaming) {
                    BloomActivityGlyph(phase = spritePhase, size = 18.dp, tint = bloom.accent)
                } else if (segments.isNotEmpty()) {
                    IconButton(onClick = onQuote, modifier = Modifier.size(30.dp)) {
                        BloomArtIcon("reply", size = 17.dp, tint = bloom.dim)
                    }
                }
            }
            if (!activityLabel.isNullOrBlank()) {
                Text(activityLabel, fontSize = 11.5.sp, color = bloom.mute)
            }
        }

        message.forwardRef?.let { ForwardQuoteBar(it, onSelSurface = false) }

        if (message.images.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                message.images.forEach { img ->
                    MarkdownImageCard(img.name, img.url, imageLoader, onDownloadUrl)
                }
            }
        }

        // Start-of-turn waiting state
        if (streaming && !thinkingLive && message.content.isEmpty() && detailEvents.isEmpty()) {
            if (!activityLabel.isNullOrBlank()) {
                Text(activityLabel, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
            } else {
                WaitingIndicator(progressKey = "start", immediate = true)
            }
        }

        // Interleaved text + TimelineBlocks by `contentOffset`!
        if (segments.isNotEmpty()) {
            val bodyInteraction = remember { MutableInteractionSource() }
            val bodyPressed by bodyInteraction.collectIsPressedAsState()
            val bodyScale by animateFloatAsState(
                targetValue = if (bodyPressed) 0.985f else 1f,
                animationSpec = if (bodyPressed) tween(90) else tween(300, easing = BloomEase),
                label = "agent_body_press",
            )
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                segments.forEachIndexed { segIdx, seg ->
                    if (seg.text.isNotEmpty()) {
                        val isErrorBody = message.status == MessageStatus.ERROR && segIdx == segments.lastIndex
                        if (isErrorBody) {
                            Surface(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .graphicsLayer { scaleX = bodyScale; scaleY = bodyScale }
                                    .clip(BloomShape(20.dp))
                                    .combinedClickable(
                                        interactionSource = bodyInteraction,
                                        indication = null,
                                        onClick = {},
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            onLongPressActions()
                                        },
                                    ),
                                shape = BloomShape(20.dp),
                                color = bloom.mix(bloom.error, bloom.pane, 0.12f),
                            ) {
                                Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                                    MarkdownView(
                                        markdown = seg.text,
                                        imageLoader = imageLoader,
                                        onOpenFile = onOpenFile,
                                        onDownloadUrl = onDownloadUrl,
                                        onHoldCopy = onCopied,
                                    )
                                }
                            }
                        } else {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .graphicsLayer { scaleX = bodyScale; scaleY = bodyScale }
                                    .combinedClickable(
                                        interactionSource = bodyInteraction,
                                        indication = null,
                                        onClick = {},
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            copyToClipboard(context, "Reply", message.content)
                                            onCopied("Copied")
                                            onLongPressActions()
                                        },
                                    )
                                    .padding(horizontal = 2.dp),
                            ) {
                                CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                                    MarkdownView(
                                        markdown = seg.text,
                                        imageLoader = imageLoader,
                                        onOpenFile = onOpenFile,
                                        onDownloadUrl = onDownloadUrl,
                                        onHoldCopy = onCopied,
                                    )
                                }
                                if (streaming && segIdx == segments.lastIndex && !thinkingLive) {
                                    Spacer(Modifier.height(4.dp))
                                    StreamingCursor()
                                }
                            }
                        }
                    }

                    val hasLiveHere = segIdx == liveAt && thinkingLive
                    if (seg.events.isNotEmpty() || hasLiveHere) {
                        TimelineBlockList(
                            events = seg.events,
                            liveText = if (hasLiveHere) message.liveThinking else null,
                            liveSince = if (hasLiveHere) message.liveThinkingSince else null,
                            turnRunning = streaming,
                            summarized = message.isSummary,
                            workspaceNameOf = workspaceNameOf,
                            onOpenFile = onOpenFile,
                            onOpenWorkspace = onOpenWorkspace,
                            onLoadDetails = onLoadDetails,
                            onLoadSubagent = onLoadSubagent,
                            onCancelSubagent = onCancelSubagent,
                            onCopied = onCopied,
                        )
                    }
                }
            }
        }

        // Mid-turn silent stall detector (`messages.tsx:1354`)
        if (streaming && !thinkingLive && activityLabel.isNullOrBlank() &&
            (message.content.isNotEmpty() || detailEvents.isNotEmpty()) &&
            !TimelineEngine.workInFlight(detailEvents)
        ) {
            val progressKey = "${message.content.length}:${detailEvents.size}:${detailEvents.count { it.toolResult != null }}"
            WaitingIndicator(progressKey = progressKey, immediate = false)
        }

        if (!streaming && message.status == MessageStatus.ERROR) {
            StatusPill("Error", bloom.mix(bloom.error, bloom.pane, 0.15f), bloom.error)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HeaderMetaRow(
    model: String?,
    effort: String?,
    fast: Boolean,
    contextUsed: Long?,
    contextWindow: Long?,
) {
    val bloom = LocalBloomColors.current
    if (model.isNullOrBlank() && effort.isNullOrBlank() && !fast && (contextWindow == null || contextWindow <= 0L)) return
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (!effort.isNullOrBlank()) {
            Text(
                text = effort,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
                color = bloom.strong,
            )
        }
        if (fast) {
            Text(
                text = "⚡",
                fontSize = 11.5.sp,
                color = bloom.strong,
            )
        }
        if (!model.isNullOrBlank() || (contextWindow != null && contextWindow > 0L)) {
            BloomModelMeter(
                model = model,
                contextUsed = contextUsed,
                contextWindow = contextWindow,
            )
        }
    }
}

/**
 * Renders `TimelineEngine.timelineBlocks(events)` with exact Bloom banner splicing,
 * StepBoxes, SubAgentCards, and PanelActionItems.
 */
@Composable
private fun TimelineBlockList(
    events: List<StreamEvent>,
    liveText: String?,
    liveSince: Long?,
    turnRunning: Boolean,
    summarized: Boolean,
    workspaceNameOf: (String) -> String?,
    onOpenFile: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onLoadDetails: () -> Unit,
    onLoadSubagent: (String) -> Unit,
    onCancelSubagent: (String) -> Unit,
    onCopied: (String) -> Unit,
) {
    val blocks = remember(events) { TimelineEngine.timelineBlocks(events) }
    val liveOwnBox = liveText != null && blocks.lastOrNull() !is TimelineBlock.Steps

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        blocks.forEachIndexed { idx, block ->
            val prevIsBannerLike = idx > 0 && (blocks[idx - 1] is TimelineBlock.Banner || blocks[idx - 1] is TimelineBlock.Action)
            val nextIsBannerLike = idx < blocks.lastIndex && (blocks[idx + 1] is TimelineBlock.Banner || blocks[idx + 1] is TimelineBlock.Action)
            val bannerShape = BloomShape(
                topStart = if (prevIsBannerLike) 6.dp else 20.dp,
                topEnd = if (prevIsBannerLike) 6.dp else 20.dp,
                bottomStart = if (nextIsBannerLike) 6.dp else 20.dp,
                bottomEnd = if (nextIsBannerLike) 6.dp else 20.dp,
            )

            when (block) {
                is TimelineBlock.Steps -> {
                    val attachLive = idx == blocks.lastIndex && liveText != null
                    BloomStepBox(
                        events = block.events,
                        liveText = if (attachLive) liveText else null,
                        liveSince = if (attachLive) liveSince else null,
                        turnRunning = turnRunning,
                        summarized = summarized,
                        onOpenFile = onOpenFile,
                        onLoadDetails = onLoadDetails,
                        onCopied = onCopied,
                    )
                }
                is TimelineBlock.Banner -> {
                    BannerItem(
                        ev = block.ev,
                        shape = bannerShape,
                        onOpenFile = onOpenFile,
                        onLoadDetails = onLoadDetails,
                        onCopied = onCopied,
                    )
                }
                is TimelineBlock.Action -> {
                    PanelActionItem(
                        ev = block.ev,
                        action = block.action,
                        shape = bannerShape,
                        workspaceNameOf = workspaceNameOf,
                        onOpenWorkspace = onOpenWorkspace,
                        onOpenFile = onOpenFile,
                        onLoadDetails = onLoadDetails,
                        onCopied = onCopied,
                    )
                }
                is TimelineBlock.SubAgent -> {
                    SubAgentItem(
                        ev = block.ev,
                        turnRunning = turnRunning,
                        summarized = summarized,
                        workspaceNameOf = workspaceNameOf,
                        onOpenFile = onOpenFile,
                        onOpenWorkspace = onOpenWorkspace,
                        onLoadDetails = onLoadDetails,
                        onLoadSubagent = onLoadSubagent,
                        onCancelSubagent = onCancelSubagent,
                        onCopied = onCopied,
                    )
                }
            }
        }
        if (liveOwnBox) {
            BloomStepBox(
                events = emptyList(),
                liveText = liveText,
                liveSince = liveSince,
                turnRunning = turnRunning,
                summarized = summarized,
                onOpenFile = onOpenFile,
                onLoadDetails = onLoadDetails,
                onCopied = onCopied,
            )
        }
    }
}

/**
 * Exact Web Bloom `.step-group` (`messages.tsx:872` + `styles.css:895-975`):
 * - Collapsed: `24dp` `--soft` pill, NO chevron arrow, shows live `Thinking · Xs` + `stepSummary` + `·`-joined tool names (`+N`)
 * - Expanded: `22dp` `10% accent + pane` surface; auto-opens while live thinking and auto-folds when done unless manually toggled
 * - DOUBLE-TAP anywhere inside expanded tool list collapses it immediately (`useToolCollapse`)!
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BloomStepBox(
    events: List<StreamEvent>,
    liveText: String?,
    liveSince: Long?,
    turnRunning: Boolean,
    summarized: Boolean,
    onOpenFile: (String) -> Unit,
    onLoadDetails: () -> Unit,
    onCopied: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    var toggled by remember { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: (liveText != null)
    val liveSecs = rememberElapsedSeconds(liveSince)
    val tools = remember(events) { TimelineEngine.stepTools(events) }
    val summaryText = remember(events, liveText != null) {
        val counted = if (liveText != null) events + StreamEvent(kind = "thinking") else events
        TimelineEngine.stepSummary(counted)
    }
    val canDoubleTapCollapse = open && events.any { it.kind == "tool_use" || it.kind == "tool_result" }
    val collapseAction = remember(haptic) {
        {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            toggled = false
        }
    }

    val groupRadius by animateDpAsState(
        targetValue = if (open) 22.dp else 24.dp,
        animationSpec = tween(320, easing = BloomEase),
        label = "stepGroupRadius",
    )
    val groupBg = if (open) bloom.mix(bloom.accent, bloom.pane, 0.10f) else bloom.soft

    Surface(
        shape = BloomShape(groupRadius),
        color = groupBg,
        modifier = Modifier
            .fillMaxWidth()
            .pointerInput(canDoubleTapCollapse) {
                if (canDoubleTapCollapse) {
                    detectTapGestures(onDoubleTap = { collapseAction() })
                }
            },
    ) {
        Column(modifier = Modifier.padding(if (open) 5.dp else 0.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .clip(
                        if (open) BloomShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 9.dp, bottomEnd = 9.dp)
                        else BloomShape(24.dp),
                    )
                    .clickable {
                        if (!open && summarized) onLoadDetails()
                        toggled = !open
                    }
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FlowRow(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    if (liveText != null && !open) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            BloomActivityGlyph(phase = BloomPhase.THINKING, size = 15.dp, tint = bloom.accent)
                            Text(
                                text = "Thinking · ${liveSecs}s",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = bloom.strong,
                            )
                        }
                    }
                    Text(
                        text = summaryText,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (open) bloom.ink else bloom.ink,
                    )
                    if (!open && tools.isNotEmpty()) {
                        val shown = tools.take(6).joinToString(" · ") { TimelineEngine.chipLabelFor(it) }
                        val extra = if (tools.size > 6) " +${tools.size - 6}" else ""
                        Text(
                            text = shown + extra,
                            fontSize = 12.sp,
                            color = bloom.mute,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            AnimatedVisibility(
                visible = open,
                enter = expandVertically(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(200)) + fadeOut(tween(130)),
            ) {
                Column(
                    modifier = Modifier.padding(top = 3.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    val totalRows = events.size + if (liveText != null) 1 else 0
                    events.forEachIndexed { idx, ev ->
                        val isLast = idx == totalRows - 1
                        val rowShape = if (isLast) {
                            BloomShape(topStart = 7.dp, topEnd = 7.dp, bottomStart = 17.dp, bottomEnd = 17.dp)
                        } else {
                            BloomShape(7.dp)
                        }
                        EventItemRow(
                            ev = ev,
                            shape = rowShape,
                            turnRunning = turnRunning,
                            summarized = summarized,
                            onOpenFile = onOpenFile,
                            onLoadDetails = onLoadDetails,
                            onCopied = onCopied,
                            onDoubleTapCollapse = if (canDoubleTapCollapse) collapseAction else null,
                        )
                    }
                    if (liveText != null) {
                        LiveThinkingRow(
                            text = liveText,
                            secs = liveSecs,
                            shape = BloomShape(topStart = 7.dp, topEnd = 7.dp, bottomStart = 17.dp, bottomEnd = 17.dp),
                            onOpenFile = onOpenFile,
                            onCopied = onCopied,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Exact Web Bloom `.event` (`messages.tsx:440-575` + `styles.css:1100-1155`):
 * - Bold `--strong` tool chip (with `alarm` icon for `ScheduleWakeup`), elapsed / live timer
 * - Inline `--soft` capsule buttons: `Details`/`Hide`, `Result · Xk chars`/`Hide result`
 * - Summary line (hold-copy + clickable file/ViewImage)
 * - Multiline tool calls show their `MarkdownView(inToolCall = true)` body open by default!
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
private fun EventItemRow(
    ev: StreamEvent,
    shape: androidx.compose.ui.graphics.Shape,
    turnRunning: Boolean,
    summarized: Boolean,
    onOpenFile: (String) -> Unit,
    onLoadDetails: () -> Unit,
    onCopied: (String) -> Unit,
    onDoubleTapCollapse: (() -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    var resultOpen by remember { mutableStateOf(false) }
    var bodyOpen by remember { mutableStateOf(false) }

    val isResult = ev.kind == "tool_result"
    val isToolUse = ev.kind == "tool_use"
    val toolName = if (isToolUse) StreamMerger.toolNameOf(ev) else null
    val isSchedule = toolName != null && toolName in TimelineEngine.SCHEDULE_TOOLS
    val isError = ev.toolResultIsError || ev.isError
    val running = turnRunning && isToolUse && ev.toolResult == null && ev.resultLength == null && ev.durationMs == null
    val runningSecs = rememberElapsedSeconds(if (running) ev.startedAt else null)

    val chipText = when {
        toolName != null -> TimelineEngine.chipLabelFor(toolName)
        ev.kind == "thinking" -> buildString {
            append(if (ev.durationMs != null) "Thought for ${TimelineEngine.formatRunTime(ev.durationMs)}" else "Thinking")
            ev.tokens?.takeIf { it > 0L }?.let { tok ->
                val s = if (tok < 1000L) "$tok" else String.format(Locale.US, "%.1fk", tok / 1000.0)
                append(" · $s tokens")
            }
        }
        ev.kind == "tool_result" -> "Result"
        ev.kind == "error" -> "Error"
        else -> ev.kind
    }

    val bodyLen = ev.bodyLength ?: ev.content.length
    val multiLine = isToolUse && (ev.content.contains('\n') || bodyLen > ev.content.length)
    val viewImagePath = remember(ev) { TimelineEngine.viewImagePath(ev) }
    val summary = remember(ev, viewImagePath) {
        viewImagePath ?: if (isToolUse) StreamMerger.toolSummaryOf(ev)
            .replace("`", "").takeUnless { it == toolName || it.length > 160 }.orEmpty() else ""
    }
    val longBody = remember(ev.content, bodyLen) { TimelineEngine.longToolBody(ev.content, bodyLen) }
    val showBodyByDefault = isToolUse && !longBody && (multiLine || summary.isEmpty())
    val hasHiddenBody = isToolUse && !showBodyByDefault && (longBody || bodyLen > summary.length + 16)
    val resultLen = if (isResult) (ev.contentLength ?: ev.content.length) else (ev.resultLength ?: ev.toolResult?.length ?: 0)
    val hasResult = isToolUse && (ev.toolResult != null || ev.resultLength != null)
    val bodyMissing = summarized && !isToolUse && ev.content.isEmpty() && (ev.contentLength ?: 0) > 0
    val toolBodyMissing = summarized && isToolUse && showBodyByDefault && bodyLen > ev.content.length

    val clickableFilePath = remember(viewImagePath, ev.toolInput?.filePath, summary) {
        viewImagePath
            ?: ev.toolInput?.filePath
            ?: FileRefMatcher.inlineFileRef(summary)
    }

    val rowBg = if (isError) {
        bloom.mix(bloom.error, bloom.pane, 0.11f)
    } else {
        bloom.mix(bloom.accent, bloom.pane, 0.03f)
    }

    val latestDoubleTap by rememberUpdatedState(onDoubleTapCollapse)
    Surface(
        shape = shape,
        color = rowBg,
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (onDoubleTapCollapse != null) {
                    Modifier.pointerInput(true) {
                        detectTapGestures(onDoubleTap = { latestDoubleTap?.invoke() })
                    }
                } else {
                    Modifier
                },
            ),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            // `.event-row`
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.align(Alignment.CenterVertically),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (isSchedule) {
                        BloomArtIcon("alarm", size = 15.dp, tint = bloom.strong)
                    }
                    Text(
                        text = chipText,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isError) bloom.error else bloom.strong,
                        modifier = if (viewImagePath != null) {
                            Modifier.clickable { onOpenFile(viewImagePath) }
                        } else {
                            Modifier
                        },
                    )
                }

                if (isToolUse && ev.durationMs != null) {
                    Text(
                        text = TimelineEngine.formatRunTime(ev.durationMs),
                        fontSize = 11.5.sp,
                        color = bloom.mute,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                } else if (running && ev.startedAt != null) {
                    Text(
                        text = formatDuration(runningSecs * 1000L),
                        fontSize = 11.5.sp,
                        color = bloom.accent,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                }

                if (hasHiddenBody) {
                    EventInlinePill(
                        label = if (bodyOpen) "Hide" else "Details",
                        active = bodyOpen,
                        onClick = {
                            if (summarized) onLoadDetails()
                            bodyOpen = !bodyOpen
                        },
                    )
                }

                if (isResult || hasResult) {
                    EventInlinePill(
                        label = (if (resultOpen) "Hide result" else "Result") + " · ${TimelineEngine.formatCharCount(resultLen)}",
                        active = resultOpen,
                        isError = isError,
                        onClick = {
                            if (summarized) onLoadDetails()
                            resultOpen = !resultOpen
                        },
                    )
                }
            }

            // `.event-summary-line`
            if (isToolUse && summary.isNotEmpty()) {
                val summaryInteraction = remember { MutableInteractionSource() }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(BloomShape(10.dp))
                        .combinedClickable(
                            interactionSource = summaryInteraction,
                            indication = null,
                            onClick = {
                                if (clickableFilePath != null) onOpenFile(clickableFilePath)
                            },
                            onDoubleClick = onDoubleTapCollapse,
                            onLongClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                copyToClipboard(context, "Command", summary)
                                onCopied("Copied")
                            },
                        )
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = summary,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                        color = if (clickableFilePath != null) bloom.strong else bloom.ink,
                        textDecoration = if (clickableFilePath != null) TextDecoration.Underline else TextDecoration.None,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Summary-page tap-to-load placeholder
            if (bodyMissing || (toolBodyMissing && !bodyOpen)) {
                val missingLen = if (bodyMissing) (ev.contentLength ?: 0) else bodyLen
                Surface(
                    onClick = {
                        onLoadDetails()
                        if (isResult) resultOpen = true else bodyOpen = true
                    },
                    shape = BloomShape(12.dp),
                    color = bloom.soft,
                ) {
                    Text(
                        text = "${TimelineEngine.formatCharCount(missingLen)} · tap to load",
                        fontSize = 12.sp,
                        color = bloom.dim,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }

            // Event body (thinking text or multiline tool body like Bash/Edit!)
            if (isResult) {
                AnimatedVisibility(
                    visible = resultOpen && ev.content.isNotEmpty(),
                    enter = expandVertically(tween(220, easing = BloomEase)) + fadeIn(tween(150)),
                    exit = shrinkVertically(tween(170)) + fadeOut(tween(110)),
                ) {
                    EventResultBody(
                        text = ev.content,
                        isMarkdown = ev.isMarkdown,
                        onOpenFile = onOpenFile,
                        onCopied = onCopied,
                        onDoubleTapCollapse = onDoubleTapCollapse,
                    )
                }
            } else {
                val bodyText = remember(ev.content, summary, isToolUse) {
                    if (isToolUse) TimelineEngine.commandBody(ev.content, toolName, summary) else ev.content
                }
                val showBody = !bodyMissing && !toolBodyMissing && bodyText.isNotBlank() &&
                    (!isToolUse || showBodyByDefault || bodyOpen)
                AnimatedVisibility(
                    visible = showBody,
                    enter = expandVertically(tween(220, easing = BloomEase)) + fadeIn(tween(150)),
                    exit = shrinkVertically(tween(170)) + fadeOut(tween(110)),
                ) {
                    CompositionLocalProvider(LocalContentColor provides if (ev.kind == "thinking") bloom.dim else bloom.ink) {
                        MarkdownView(
                            markdown = bodyText,
                            onOpenFile = onOpenFile,
                            onHoldCopy = onCopied,
                            onDoubleClick = onDoubleTapCollapse,
                            selectable = false,
                            inToolCall = isToolUse,
                        )
                    }
                }

                // Edit tool fallback structured diff if content didn't include code fence
                val editInput = ev.toolInput
                if (isToolUse && bodyText.isBlank() && editInput != null && (editInput.oldString != null || editInput.newString != null)) {
                    val synthDiff = remember(editInput) {
                        buildString {
                            editInput.oldString?.lines()?.forEach { appendLine("-$it") }
                            editInput.newString?.lines()?.forEach { appendLine("+$it") }
                        }.trimEnd()
                    }
                    if (synthDiff.isNotEmpty()) {
                        BloomCodeBlockCard(
                            block = MdBlock.CodeBlock("diff", synthDiff),
                            inToolCall = true,
                            onHoldCopy = onCopied,
                            onDoubleClick = onDoubleTapCollapse,
                        )
                    }
                }

                // Tool Result expandable panel
                AnimatedVisibility(
                    visible = hasResult && resultOpen && !ev.toolResult.isNullOrEmpty(),
                    enter = expandVertically(tween(220, easing = BloomEase)) + fadeIn(tween(150)),
                    exit = shrinkVertically(tween(170)) + fadeOut(tween(110)),
                ) {
                    EventResultBody(
                        text = ev.toolResult.orEmpty(),
                        isMarkdown = ev.toolResultIsMarkdown,
                        onOpenFile = onOpenFile,
                        onCopied = onCopied,
                        onDoubleTapCollapse = onDoubleTapCollapse,
                    )
                }
            }
        }
    }
}

@Composable
private fun EventInlinePill(
    label: String,
    active: Boolean = false,
    isError: Boolean = false,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val bg = when {
        isError -> bloom.mix(bloom.error, bloom.pane, 0.14f)
        active -> bloom.sel
        else -> bloom.soft
    }
    val fg = when {
        isError -> bloom.error
        active -> bloom.selink
        else -> bloom.strong
    }
    Surface(
        modifier = Modifier.clip(BloomShape(18.dp)).clickable(onClick = onClick),
        shape = BloomShape(18.dp),
        color = bg,
    ) {
        Text(
            text = label,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Medium,
            color = fg,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
        )
    }
}

@Composable
private fun EventResultBody(
    text: String,
    isMarkdown: Boolean,
    onOpenFile: (String) -> Unit,
    onCopied: (String) -> Unit,
    onDoubleTapCollapse: (() -> Unit)? = null,
) {
    val bloom = LocalBloomColors.current
    val clipped = if (text.length > 12_000) text.take(12_000) + "\n… (${text.length} chars)" else text
    if (isMarkdown) {
        CompositionLocalProvider(LocalContentColor provides bloom.ink) {
            MarkdownView(
                markdown = clipped,
                onOpenFile = onOpenFile,
                onHoldCopy = onCopied,
                onDoubleClick = onDoubleTapCollapse,
                selectable = false,
                inToolCall = true,
            )
        }
    } else {
        BloomCodeBlockCard(
            block = MdBlock.CodeBlock("", clipped),
            inToolCall = true,
            onHoldCopy = onCopied,
            onDoubleClick = onDoubleTapCollapse,
        )
    }
}

@Composable
private fun LiveThinkingRow(
    text: String,
    secs: Long,
    shape: androidx.compose.ui.graphics.Shape,
    onOpenFile: (String) -> Unit,
    onCopied: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    Surface(
        shape = shape,
        color = bloom.mix(bloom.accent, bloom.pane, 0.04f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                BloomActivityGlyph(phase = BloomPhase.THINKING, size = 16.dp, tint = bloom.accent)
                Text(
                    text = "Thinking · ${secs}s",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.strong,
                )
            }
            if (text.isNotBlank()) {
                CompositionLocalProvider(LocalContentColor provides bloom.dim) {
                    MarkdownView(
                        markdown = text,
                        onOpenFile = onOpenFile,
                        onHoldCopy = onCopied,
                        selectable = false,
                        inToolCall = true,
                    )
                }
            } else {
                ThinkingShimmerBar()
            }
        }
    }
}

/**
 * Exact Web Bloom `.subagent-item` (`messages.tsx:582-730` + `styles.css:976-1015`):
 * - `18dp` -> `24dp` `--soft` card, `24dp` circular status badge on `--pane`, counts, duration, Cancel pill
 * - Expanded: prompt + recursive `TimelineBlockList` (nested subagents & events!) + summary + usage
 */
@Composable
private fun SubAgentItem(
    ev: StreamEvent,
    turnRunning: Boolean,
    summarized: Boolean,
    workspaceNameOf: (String) -> String?,
    onOpenFile: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onLoadDetails: () -> Unit,
    onLoadSubagent: (String) -> Unit,
    onCancelSubagent: (String) -> Unit,
    onCopied: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    val sa = ev.subagent ?: return
    var open by remember(sa.taskId) { mutableStateOf(false) }
    val needsLoad = (sa.eventCount ?: 0) > (sa.events?.size ?: 0)
    LaunchedEffect(open, needsLoad) {
        if (open && needsLoad) onLoadSubagent(sa.taskId)
    }

    val isDone = ev.kind == "subagent_done" || sa.status in setOf("completed", "failed", "stopped")
    val isRunning = !isDone
    val allInner = sa.events.orEmpty()
    val totalCount = allInner.size.takeIf { it > 0 } ?: sa.eventCount ?: 0
    val countsLabel = remember(allInner, totalCount) {
        if (allInner.isNotEmpty()) {
            val thinkN = allInner.count { it.kind == "thinking" }
            val toolN = allInner.count { it.kind == "tool_use" }
            val textN = allInner.count { it.kind == "text" }
            val nestedN = TimelineEngine.foldSubagents(allInner).size
            listOfNotNull(
                if (thinkN > 0) "$thinkN thinking" else null,
                if (toolN > 0) "$toolN tool(s)" else null,
                if (textN > 0) "$textN text" else null,
                if (nestedN > 0) "$nestedN subagent(s)" else null,
            ).joinToString(" · ")
        } else if (totalCount > 0) {
            "$totalCount event(s)"
        } else {
            ""
        }
    }
    val ranMs = sa.durationMs ?: if (isRunning) null else sa.usage?.durationMs
    val usageStr = sa.usage?.let { "${Math.round(it.totalTokens / 1000.0)}k tokens · ${it.toolUses} tools" }
    val subtitle = sa.description.ifBlank { if (isRunning && !sa.lastTool.isNullOrBlank()) "using ${sa.lastTool}" else "" }

    val cardRadius by animateDpAsState(
        targetValue = if (open) 24.dp else 18.dp,
        animationSpec = tween(320, easing = BloomEase),
        label = "subagentRadius",
    )
    val chevronRot by animateFloatAsState(
        targetValue = if (open) 180f else 0f,
        animationSpec = tween(250, easing = BloomEase),
        label = "subagentChevron",
    )

    Surface(
        shape = BloomShape(cardRadius),
        color = bloom.soft,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(BloomShape(18.dp))
                    .clickable {
                        val willOpen = !open
                        open = willOpen
                        if (willOpen && summarized) onLoadDetails()
                    }
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(CircleShape)
                            .background(bloom.pane),
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            isRunning -> BloomActivityGlyph(phase = BloomPhase.WORKING, size = 16.dp, tint = bloom.accent)
                            sa.status == "completed" -> Text("✓", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = bloom.ok)
                            sa.status == "stopped" -> Text("◼", fontSize = 10.sp, color = bloom.dim)
                            else -> Text("✗", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = bloom.error)
                        }
                    }
                    Text(
                        text = sa.agentType?.ifBlank { "Agent" } ?: "Agent",
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.ink,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (ranMs != null) {
                        Text(TimelineEngine.formatRunTime(ranMs), fontSize = 11.5.sp, color = bloom.mute)
                    }
                    if (isRunning) {
                        Surface(
                            onClick = { onCancelSubagent(sa.taskId) },
                            shape = BloomShape(18.dp),
                            color = bloom.pane,
                        ) {
                            Text(
                                text = "Cancel",
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = bloom.error,
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            )
                        }
                    }
                    BloomArtIcon("expand_more", size = 17.dp, tint = bloom.dim, modifier = Modifier.rotate(chevronRot))
                }
                if (subtitle.isNotEmpty()) {
                    Text(subtitle, fontSize = 13.sp, color = bloom.dim)
                }
                if (countsLabel.isNotEmpty()) {
                    Text(countsLabel, fontSize = 11.5.sp, color = bloom.mute)
                }
            }

            AnimatedVisibility(
                visible = open,
                enter = expandVertically(tween(260, easing = BloomEase)) + fadeIn(tween(180)),
                exit = shrinkVertically(tween(200)) + fadeOut(tween(130)),
            ) {
                Column(
                    modifier = Modifier.padding(start = 6.dp, end = 6.dp, bottom = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (!sa.prompt.isNullOrBlank()) {
                        Surface(shape = BloomShape(14.dp), color = bloom.pane) {
                            Box(Modifier.padding(10.dp)) {
                                CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                                    MarkdownView(
                                        markdown = sa.prompt,
                                        onOpenFile = onOpenFile,
                                        onHoldCopy = onCopied,
                                        selectable = false,
                                        inToolCall = true,
                                    )
                                }
                            }
                        }
                    }
                    if (needsLoad || (sa.prompt == null && sa.hasPrompt) || (sa.summary == null && sa.summaryLength != null)) {
                        Text(
                            text = "Loading…",
                            fontSize = 12.sp,
                            color = bloom.mute,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    if (allInner.isNotEmpty()) {
                        TimelineBlockList(
                            events = allInner,
                            liveText = null,
                            liveSince = null,
                            turnRunning = turnRunning && isRunning,
                            summarized = summarized,
                            workspaceNameOf = workspaceNameOf,
                            onOpenFile = onOpenFile,
                            onOpenWorkspace = onOpenWorkspace,
                            onLoadDetails = onLoadDetails,
                            onLoadSubagent = onLoadSubagent,
                            onCancelSubagent = onCancelSubagent,
                            onCopied = onCopied,
                        )
                    }
                    if (!sa.summary.isNullOrBlank()) {
                        Surface(shape = BloomShape(14.dp), color = bloom.pane) {
                            Box(Modifier.padding(10.dp)) {
                                CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                                    MarkdownView(
                                        markdown = sa.summary,
                                        onOpenFile = onOpenFile,
                                        onHoldCopy = onCopied,
                                        selectable = false,
                                        inToolCall = true,
                                    )
                                }
                            }
                        }
                    }
                    if (usageStr != null) {
                        Text(
                            text = usageStr,
                            fontSize = 11.5.sp,
                            color = bloom.mute,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        }
    }
}

/**
 * Exact Web Bloom `.banner` (`messages.tsx:86-148` + `styles.css:1016-1099`):
 * - Spliced corners when consecutive (`20/20/6/6dp` -> `6/6/20/20dp`)
 * - Folding long `wakeup`/`schedule`/`skill` prompts with `More`/`Less` pill on `--pane`
 * - Markdown body when expanded!
 */
@Composable
internal fun BannerItem(
    ev: StreamEvent,
    shape: androidx.compose.ui.graphics.Shape = BloomShape(20.dp),
    onOpenFile: (String) -> Unit = {},
    onLoadDetails: () -> Unit = {},
    onCopied: (String) -> Unit = {},
) {
    val bloom = LocalBloomColors.current
    val semantic = LocalSemanticColors.current
    var open by remember { mutableStateOf(false) }

    val level = TimelineEngine.bannerLevelOf(ev)
    val iconName = TimelineEngine.bannerIconOf(level)
    val label = TimelineEngine.bannerLabel(level)
    val folds = TimelineEngine.bannerFolds(level, ev.content)
    val truncated = (ev.contentLength ?: 0) > ev.content.length

    val (bg, signal) = when (level) {
        "error" -> bloom.mix(bloom.error, bloom.pane, 0.11f) to bloom.error
        "warning" -> bloom.mix(semantic.warningAccent, bloom.pane, 0.10f) to semantic.warningAccent
        else -> bloom.soft to bloom.strong
    }
    val folded = folds && !open

    Surface(
        shape = shape,
        color = bg,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(
                horizontal = 12.dp,
                vertical = if (folded) 7.dp else 9.dp,
            ),
            verticalAlignment = if (folded || level == "compact" || level == "retry") Alignment.CenterVertically else Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            BloomArtIcon(iconName, size = 20.dp, tint = signal)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (folded) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (label != null) {
                            Text(label, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = signal)
                        }
                        Text(
                            text = TimelineEngine.bannerFirstLine(ev.content),
                            fontSize = 13.sp,
                            color = bloom.dim,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                } else {
                    if (label != null) {
                        Text(label, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = signal)
                    }
                    if (ev.kind == "notice" || ev.kind == "error") {
                        CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                            MarkdownView(
                                markdown = ev.content,
                                onOpenFile = onOpenFile,
                                onHoldCopy = onCopied,
                                selectable = false,
                                inToolCall = true,
                            )
                        }
                    } else {
                        Text(
                            text = ev.content,
                            fontSize = 13.5.sp,
                            color = if (level == "compact" || level == "retry") bloom.dim else bloom.ink,
                        )
                    }
                }
            }
            if (folds || truncated) {
                Surface(
                    onClick = {
                        if (truncated) onLoadDetails()
                        open = !open
                    },
                    shape = BloomShape(16.dp),
                    color = bloom.pane,
                ) {
                    Text(
                        text = if (open) "Less" else "More",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.strong,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                    )
                }
            }
        }
    }
}

/**
 * Exact Web Bloom `.banner-action` (`messages.tsx:180-255`):
 * Panel calls with cross-session effects (`start_session`, `message_session`, `finish_task`, etc.)
 * rendered standalone with clickable target session jump + expandable quote/result.
 */
@Composable
private fun PanelActionItem(
    ev: StreamEvent,
    action: String,
    shape: androidx.compose.ui.graphics.Shape,
    workspaceNameOf: (String) -> String?,
    onOpenWorkspace: (String) -> Unit,
    onOpenFile: (String) -> Unit,
    onLoadDetails: () -> Unit,
    onCopied: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    var open by remember { mutableStateOf(false) }
    val parts = remember(ev.content, ev.toolResult, action) {
        TimelineEngine.parseActionParts(ev, action, workspaceNameOf)
    }
    val failed = ev.toolResultIsError
    val result = ev.toolResult.orEmpty()
    val partial = (ev.resultLength ?: 0) > result.length || (ev.bodyLength ?: 0) > ev.content.length
    val preview = remember(parts.quote) { TimelineEngine.bannerFirstLine(parts.quote) }
    val canExpand = parts.quote.isNotEmpty() || result.isNotEmpty() || partial

    val signal = if (failed) bloom.error else bloom.strong
    val bg = if (failed) bloom.mix(bloom.error, bloom.pane, 0.11f) else bloom.soft
    val iconName = when {
        failed -> "error"
        action == "finish_task" -> "checklist"
        else -> "reply"
    }

    Surface(shape = shape, color = bg, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = if (open) 9.dp else 7.dp),
            verticalAlignment = if (open) Alignment.Top else Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            BloomArtIcon(iconName, size = 20.dp, tint = signal)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = TimelineEngine.actionLabel(action),
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = signal,
                    )
                    if (parts.targetLabel.isNotEmpty()) {
                        val sid = parts.sessionId
                        Text(
                            text = parts.targetLabel,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (sid != null) bloom.accent else bloom.ink,
                            textDecoration = if (sid != null) TextDecoration.Underline else TextDecoration.None,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .weight(1f, fill = false)
                                .then(if (sid != null) Modifier.clickable { onOpenWorkspace(sid) } else Modifier),
                        )
                    }
                }
                if (failed) {
                    Text(
                        text = TimelineEngine.bannerFirstLine(result),
                        fontSize = 12.5.sp,
                        color = bloom.error,
                        maxLines = if (open) 6 else 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (!open && preview.isNotEmpty()) {
                    Text(
                        text = preview,
                        fontSize = 12.5.sp,
                        color = bloom.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (open) {
                    if (parts.quote.isNotEmpty()) {
                        CompositionLocalProvider(LocalContentColor provides bloom.ink) {
                            MarkdownView(
                                markdown = parts.quote,
                                onOpenFile = onOpenFile,
                                onHoldCopy = onCopied,
                                selectable = false,
                                inToolCall = true,
                            )
                        }
                    }
                    if (result.isNotEmpty()) {
                        Text(
                            text = result.take(2000),
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            color = if (failed) bloom.error else bloom.dim,
                        )
                    }
                }
            }
            if (canExpand) {
                Surface(
                    onClick = {
                        if (partial) onLoadDetails()
                        open = !open
                    },
                    shape = BloomShape(16.dp),
                    color = bloom.pane,
                ) {
                    Text(
                        text = if (open) "Less" else "More",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.strong,
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun WaitingIndicator(progressKey: String, immediate: Boolean) {
    val bloom = LocalBloomColors.current
    var since by remember(progressKey) { mutableLongStateOf(System.currentTimeMillis()) }
    var now by remember(progressKey) { mutableLongStateOf(since) }
    LaunchedEffect(progressKey) {
        since = System.currentTimeMillis()
        now = since
        while (true) {
            delay(1000L)
            now = System.currentTimeMillis()
        }
    }
    val waitedMs = (now - since).coerceAtLeast(0L)
    if (!immediate && waitedMs < 5000L) return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(vertical = 4.dp),
    ) {
        BloomActivityGlyph(phase = BloomPhase.WAITING, size = 16.dp, tint = bloom.dim)
        Text(
            text = "Waiting for the model · ${waitedMs / 1000L}s",
            fontSize = 12.5.sp,
            color = bloom.dim,
        )
    }
}

@Composable
private fun rememberElapsedSeconds(sinceMs: Long?): Long {
    var secs by remember(sinceMs) {
        mutableLongStateOf(if (sinceMs == null) 0L else ((System.currentTimeMillis() - sinceMs) / 1000L).coerceAtLeast(0L))
    }
    LaunchedEffect(sinceMs) {
        if (sinceMs == null) return@LaunchedEffect
        while (true) {
            secs = ((System.currentTimeMillis() - sinceMs) / 1000L).coerceAtLeast(0L)
            delay(1000L)
        }
    }
    return secs
}

internal fun formatTime(tsMs: Long): String {
    if (tsMs <= 0L) return ""
    return runCatching { SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(tsMs)) }.getOrDefault("")
}

internal fun formatDate(tsMs: Long): String {
    if (tsMs <= 0L) return ""
    return runCatching { SimpleDateFormat("MMM d, HH:mm", Locale.getDefault()).format(Date(tsMs)) }.getOrDefault("")
}

internal fun formatRelativeTime(tsMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (tsMs <= 0L) return ""
    val diffSec = ((nowMs - tsMs) / 1000L).coerceAtLeast(0L)
    return when {
        diffSec < 60L -> "now"
        diffSec < 3600L -> "${diffSec / 60}m"
        diffSec < 86400L -> "${diffSec / 3600}h"
        diffSec < 86400L * 30L -> "${diffSec / 86400}d"
        else -> SimpleDateFormat("M/d", Locale.getDefault()).format(Date(tsMs))
    }
}

internal fun formatDuration(ms: Long): String {
    val sec = ms / 1000L
    return when {
        sec < 60L -> "${sec}s"
        sec < 3600L -> "${sec / 60}m${sec % 60}s"
        else -> "${sec / 3600}h${(sec % 3600) / 60}m"
    }
}
