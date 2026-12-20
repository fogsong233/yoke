package com.arteam.node.ui.screens.chat.components

import androidx.compose.runtime.DisposableEffect
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.AgentInfo
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.MessageStatus
import com.arteam.node.ui.components.BloomArtIcon
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.launch

/**
 * Exact math ported 1:1 from `frontend/webview/src/ui/navigation/pull.ts` and `SentMessages.tsx`.
 */
internal object SentPortalMath {
    fun pullPhase(distancePx: Float, widthPx: Float): Float {
        if (widthPx <= 0f) return 0f
        return (distancePx / (widthPx * 0.24f)).coerceIn(0f, 1f)
    }

    fun rubberBandPull(distancePx: Float, widthPx: Float, closing: Boolean): Float {
        if (distancePx <= 0f || widthPx <= 0f) return 0f
        val reach = widthPx * if (closing) 0.48f else 0.18f
        return (reach * (1.0 - exp((-distancePx / reach).toDouble()))).toFloat()
    }

    fun pullFade(pullPx: Float, widthPx: Float, closing: Boolean): Float {
        if (widthPx <= 0f) return 1f
        val reach = widthPx * if (closing) 0.48f else 0.18f
        return (1f - 0.45f * (pullPx / reach)).coerceIn(0.25f, 1f)
    }

    fun releaseSpeed(speed: Float, lastMove: Long, released: Long): Float =
        if (released - lastMove in 0L..90L) speed else 0f

    fun committed(distancePx: Float, widthPx: Float, speedPxPerMs: Float, minFlickPx: Float): Boolean =
        (distancePx > widthPx * 0.24f && speedPxPerMs > -0.4f) ||
            (speedPxPerMs > 0.58f && distancePx > minFlickPx)

    fun findAnchorMessageId(
        sentIds: List<String>,
        visibleRects: Map<String, Rect>,
        targetY: Float,
    ): String? {
        var bestDist = Float.POSITIVE_INFINITY
        var bestId: String? = null
        for (id in sentIds) {
            val r = visibleRects[id] ?: continue
            val dist = max(0f, max(r.top - targetY, targetY - r.bottom))
            if (dist < bestDist) {
                bestDist = dist
                bestId = id
            }
        }
        return bestId
    }
}

internal data class SentPortalSnapshot(
    val fingerY: Float,
    val startPhase: Float,
    val originRects: Map<String, Rect>,
    val chatBounds: Rect,
)

private val SentFlipOpenEase = CubicBezierEasing(0.18f, 0.74f, 0.25f, 1f)
private val SentFlipReturnEase = CubicBezierEasing(0.20f, 0.72f, 0.23f, 1f)
private val SentClipEase = CubicBezierEasing(0.19f, 0.88f, 0.25f, 1f)

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SentMessagesView(
    workspaceName: String,
    memberName: String?,
    sentMessages: List<ChatMessage>,
    hasMore: Boolean,
    loadingOlder: Boolean,
    connected: Boolean,
    portal: SentPortalSnapshot?,
    onReady: () -> Unit,
    transition: @Composable (String) -> Modifier,
    agents: List<AgentInfo>,
    imageLoader: ImageLoader,
    onLoadEarlier: () -> Unit,
    onRefresh: () -> Unit,
    onAlignChatForJump: suspend (msgId: String, anchorScreenY: Float) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var searchOpen by remember { mutableStateOf(false) }
    var searchFocused by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var viewWidthPx by remember { mutableFloatStateOf(1080f) }
    var listBounds by remember { mutableStateOf(Rect.Zero) }
    val cardRects = remember { mutableStateMapOf<String, Rect>() }

    // Only unpaired rows slide in. Matched messages use the shared overlay.
    val openProgress = remember { Animatable(if (portal != null) 0f else 1f) }
    val bgAlpha = remember { Animatable(0f) }
    val headerProgress = remember { Animatable(0f) }
    val fabProgress = remember { Animatable(0f) }


    var returningId by remember { mutableStateOf<String?>(null) }
    var ready by remember { mutableStateOf(false) }
    val returnProgress = remember { Animatable(0f) }

    // Right-drag rubber-band back state (`pull.ts` closing)
    var dragDistancePx by remember { mutableFloatStateOf(0f) }
    var dismissingRight by remember { mutableStateOf(false) }
    val dismissSlide = remember { Animatable(0f) }

    val focusRequester = remember { FocusRequester() }
    val listState = rememberLazyListState()

    val filtered = remember(sentMessages, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) sentMessages else sentMessages.filter { msg ->
            msg.content.lowercase().contains(q) ||
                (msg.forwardRef?.preview?.lowercase()?.contains(q) == true) ||
                msg.images.any { it.name.lowercase().contains(q) }
        }
    }

    // Dynamic top/bottom landing padding so even first/last card lands right under the finger!
    var landingTopDp by remember { mutableStateOf(4.dp) }
    var landingBottomDp by remember { mutableStateOf(96.dp) }

    val anchorId = remember(portal, sentMessages) {
        if (portal == null) null
        else SentPortalMath.findAnchorMessageId(sentMessages.map { it.id }, portal.originRects, portal.fingerY)
    }

    // Align measured root coordinates, including list padding and pagination.
    LaunchedEffect(Unit) {
        val itemOffset = if (hasMore) 1 else 0
        if (portal != null && anchorId != null) {
            val idx = sentMessages.indexOfFirst { it.id == anchorId }
            val origin = portal.originRects[anchorId]
            if (idx >= 0 && origin != null) {
                withFrameNanos {}
                val y = origin.top - listBounds.top
                if (idx == 0) landingTopDp = with(density) { y.coerceAtLeast(0f).toDp() }
                if (idx == sentMessages.lastIndex) {
                    landingBottomDp = with(density) {
                        (listBounds.bottom - origin.bottom).coerceAtLeast(0f).toDp()
                    }.coerceAtLeast(96.dp)
                }
                withFrameNanos {}
                val padding = with(density) { landingTopDp.toPx() }
                listState.scrollToItem(idx + itemOffset, (padding - y).toInt())
                repeat(2) {
                    withFrameNanos {}
                    cardRects[anchorId]?.let { listState.scrollBy(it.top - origin.top) }
                }
            }
        } else if (sentMessages.isNotEmpty()) {
            listState.scrollToItem(sentMessages.lastIndex + itemOffset)
        }
        withFrameNanos {}
        ready = true
        onReady()
        launch { bgAlpha.animateTo(1f, tween(250)) }
        launch { headerProgress.animateTo(1f, tween(340, easing = SentFlipOpenEase)) }
        launch { fabProgress.animateTo(1f, tween(420, easing = BloomEase)) }
        if (portal != null) {
            openProgress.animateTo(1f, tween(460, easing = SentFlipOpenEase))
        }
    }

    LaunchedEffect(searchOpen) {
        if (searchOpen) runCatching { focusRequester.requestFocus() }
    }

    fun triggerCloseRight() {
        if (dismissingRight || returningId != null) return
        dismissingRight = true
        scope.launch {
            dismissSlide.animateTo(1f, tween(245, easing = CubicBezierEasing(0.22f, 0.7f, 0.26f, 1f)))
            onDismiss()
        }
    }

    fun triggerJumpToCard(msgId: String) {
        if (returningId != null || dismissingRight) return
        val origin = cardRects[msgId]
        if (origin == null) {
            scope.launch {
                onAlignChatForJump(msgId, (if (listBounds.top > 0f) listBounds.top else (portal?.chatBounds?.top ?: 0f)) + 80f)
                onDismiss()
            }
            return
        }
        returningId = msgId

        scope.launch {
            // Place the destination before starting the reverse shared transition.
            onAlignChatForJump(msgId, origin.top)
            withFrameNanos {}
            returnProgress.animateTo(1f, tween(340, easing = SentFlipReturnEase))
            onDismiss()
        }
    }

    BackHandler(enabled = true) {
        when {
            searchOpen -> {
                query = ""
                searchOpen = false
            }
            else -> triggerCloseRight()
        }
    }

    val minFlickPx = with(density) { 32.dp.toPx() }
    val pullX = remember(dragDistancePx, viewWidthPx) {
        SentPortalMath.rubberBandPull(dragDistancePx, viewWidthPx, closing = true)
    }
    val pullFade = remember(pullX, viewWidthPx) {
        SentPortalMath.pullFade(pullX, viewWidthPx, closing = true)
    }

    val searchReveal by animateFloatAsState(
        targetValue = if (searchOpen) 1f else 0f,
        animationSpec = tween(390, easing = SentClipEase),
        label = "sent_search_clip",
    )

    val isReturning = returningId != null
    val retP = returnProgress.value
    val overallTx = if (dismissingRight) {
        pullX + (viewWidthPx * 0.55f - pullX) * dismissSlide.value
    } else {
        pullX
    }
    val overallAlpha = if (dismissingRight) {
        (pullFade * (1f - dismissSlide.value)).coerceIn(0f, 1f)
    } else {
        pullFade
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .onSizeChanged { viewWidthPx = it.width.toFloat().coerceAtLeast(1f) }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    if (returningId != null || dismissingRight) return@awaitEachGesture
                    val slop = viewConfiguration.touchSlop
                    var totalDx = 0f
                    var totalDy = 0f
                    var lockedRight = false
                    var lastX = down.position.x
                    var lastTime = down.uptimeMillis
                    var speed = 0f
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) {
                                if (lockedRight) {
                                    val dist = dragDistancePx
                                    if (SentPortalMath.committed(dist, viewWidthPx, SentPortalMath.releaseSpeed(speed, lastTime, change.uptimeMillis), minFlickPx)) {
                                        triggerCloseRight()
                                    } else {
                                        dragDistancePx = 0f
                                    }
                                }
                                break
                            }
                            val delta = change.positionChange()
                            if (!lockedRight) {
                                if (change.isConsumed) break
                                totalDx += delta.x
                                totalDy += delta.y
                                if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                                if (totalDx < -slop) break
                                if (totalDx > slop && abs(totalDx) > abs(totalDy) * 1.45f) {
                                    lockedRight = true
                                    change.consume()
                                    dragDistancePx = (totalDx - slop).coerceAtLeast(0f)
                                    lastX = change.position.x
                                    lastTime = change.uptimeMillis
                                }
                            } else {
                                change.consume()
                                val dt = max(1L, change.uptimeMillis - lastTime).toFloat()
                                speed = (change.position.x - lastX) / dt / density.density
                                lastX = change.position.x
                                lastTime = change.uptimeMillis
                                dragDistancePx = (dragDistancePx + delta.x).coerceAtLeast(0f)
                            }
                        }
                    } finally {
                        if (!dismissingRight) dragDistancePx = 0f
                    }
                }
            }
            .graphicsLayer {
                translationX = overallTx
                alpha = overallAlpha
            },
    ) {
        // Backdrop `--bg` (fades in smoothly on open and fades out on jump return so Chat shows through!)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    alpha = bgAlpha.value * (1f - retP)
                }
                .background(bloom.bg),
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .navigationBarsPadding(),
        ) {
            // Exact Web Bloom `.sent-heading`: 44dp `--pane` back circle (expand_more rotated 90deg!) + title/subtitle + `--sel` count pill
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .graphicsLayer {
                        val h = headerProgress.value * (1f - retP)
                        alpha = h
                        translationY = (1f - headerProgress.value) * -36f
                    }
                    .padding(start = 10.dp, end = 16.dp, top = 8.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val backInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = { triggerCloseRight() },
                    interactionSource = backInteraction,
                    shape = CircleShape,
                    color = bloom.pane,
                    modifier = Modifier.size(44.dp).bloomPressScale(backInteraction, 0.90f),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        BloomArtIcon(
                            name = "expand_more",
                            size = 20.dp,
                            tint = bloom.ink,
                            modifier = Modifier.rotate(90f),
                        )
                    }
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "My messages",
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-0.3).sp,
                        color = bloom.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = buildString {
                            if (!memberName.isNullOrBlank()) append("@$memberName · ")
                            append(workspaceName)
                        },
                        fontSize = 12.sp,
                        color = bloom.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Surface(shape = BloomShape(18.dp), color = bloom.sel) {
                    Text(
                        text = "${filtered.size}",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.selink,
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                    )
                }
            }

            if (filtered.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = if (query.isBlank()) "还没有已发送消息" else "没有匹配「$query」的消息",
                        style = MaterialTheme.typography.bodyMedium,
                        color = bloom.dim,
                    )
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .onGloballyPositioned { listBounds = it.boundsInRoot() },
                    contentPadding = PaddingValues(
                        start = 17.dp,
                        end = 17.dp,
                        top = if (query.isBlank()) landingTopDp else 4.dp,
                        bottom = if (query.isBlank()) landingBottomDp else 96.dp,
                    ),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (hasMore) {
                        item(key = "sent_earlier") {
                            Box(Modifier.fillMaxWidth().padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
                                Surface(
                                    onClick = { if (connected && !loadingOlder) onLoadEarlier() },
                                    shape = CircleShape,
                                    color = bloom.soft,
                                ) {
                                    Text(
                                        text = when {
                                            !connected -> "重连后加载更早消息"
                                            loadingOlder -> "正在加载更早消息…"
                                            else -> "加载更早消息"
                                        },
                                        fontSize = 12.sp,
                                        color = bloom.dim,
                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                                    )
                                }
                            }
                        }
                    }

                    itemsIndexed(filtered, key = { _, it -> it.id }) { idx, msg ->
                        DisposableEffect(msg.id) {
                            onDispose { cardRects.remove(msg.id) }
                        }
                        val departing = isReturning && returningId != msg.id
                        val matched = portal?.originRects?.containsKey(msg.id) == true
                        Box(Modifier.fillMaxWidth().graphicsLayer {
                            val slide = when {
                                departing -> retP * 0.28f
                                !matched -> (openProgress.value - 1f) * 0.55f
                                else -> 0f
                            }
                            translationX = viewWidthPx * slide
                            alpha = when {
                                !ready -> 0f
                                departing -> 1f - retP
                                else -> 1f
                            }
                        }) {
                            val tail = 7f + 17f * (portal?.startPhase ?: 1f)
                            UserMessageBubble(
                                message = msg, agents = agents, imageLoader = imageLoader,
                                onCancelQueued = {}, onDownloadUrl = { _, _ -> }, onCopied = {},
                                onLongPressActions = {}, sentQuery = query,
                                bottomEndRadius = (tail + (24f - tail) * openProgress.value).dp,
                                onBubbleBounds = { cardRects[msg.id] = it },
                                bubbleModifier = transition(msg.id),
                            )
                            Box(Modifier.matchParentSize().clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) { triggerJumpToCard(msg.id) })
                        }
                    }
                }
            }
        }

        // Exact `sent.css` `.sent-search`: clip-path expanding search pill + `56dp` Search FAB (long-press refreshes!)
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 16.dp, vertical = 14.dp)
                .height(56.dp)
                .graphicsLayer { alpha = (1f - retP).coerceIn(0f, 1f) },
            contentAlignment = Alignment.CenterEnd,
        ) {
            // Horizontal right-to-left clip-reveal `.sent-field` (`clip-path: inset(0 0 0 calc(100% - 56px) round 28px)`)
            if (searchReveal > 0.01f) {
                Surface(
                    shape = BloomShape(28.dp),
                    color = bloom.pane,
                    shadowElevation = 6.dp,
                    border = if (searchFocused) BorderStroke(2.dp, bloom.accent) else null,
                    modifier = Modifier
                        .fillMaxSize()
                        .drawWithContent {
                            val leftClip = (1f - searchReveal) * (size.width - 56.dp.toPx()).coerceAtLeast(0f)
                            clipRect(left = leftClip, top = -24f, right = size.width + 24f, bottom = size.height + 24f) {
                                this@drawWithContent.drawContent()
                            }
                        }
                        .graphicsLayer { alpha = (searchReveal * 2.4f).coerceIn(0f, 1f) },
                ) {
                    Row(
                        modifier = Modifier.fillMaxSize().padding(start = 16.dp, end = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        BloomArtIcon("search", size = 20.dp, tint = bloom.strong)
                        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (query.isEmpty()) {
                                Text("Filter messages…", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                            }
                            BasicTextField(
                                value = query,
                                onValueChange = { query = it },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                                cursorBrush = SolidColor(bloom.accent),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .focusRequester(focusRequester)
                                    .onFocusChanged { searchFocused = it.isFocused },
                            )
                        }
                        Surface(
                            onClick = {
                                if (query.isNotEmpty()) query = "" else searchOpen = false
                            },
                            shape = CircleShape,
                            color = bloom.soft,
                            modifier = Modifier.size(44.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                BloomArtIcon("close", size = 18.dp, tint = bloom.ink)
                            }
                        }
                    }
                }
            }

            // `56dp` circular Search FAB (`sent-find`): tap opens search, LONG-PRESS triggers refresh!
            val fabAlpha = (1f - searchReveal * 2.2f).coerceIn(0f, 1f)
            if (fabAlpha > 0.01f) {
                val fabInteraction = remember { MutableInteractionSource() }
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .graphicsLayer {
                            val s = (0.76f + 0.24f * fabProgress.value) * (1f - 0.30f * searchReveal)
                            scaleX = s
                            scaleY = s
                            rotationZ = -44f * (1f - fabProgress.value) + 28f * searchReveal
                            alpha = fabAlpha
                        }
                        .bloomPressScale(fabInteraction, 0.91f)
                        .clip(CircleShape)
                        .background(bloom.accent)
                        .combinedClickable(
                            interactionSource = fabInteraction,
                            indication = null,
                            onClick = { searchOpen = true },
                            onLongClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                onRefresh()
                            },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    BloomArtIcon("search", size = 26.dp, tint = bloom.on)
                    if (query.isNotBlank()) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(top = 8.dp, end = 8.dp)
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(bloom.on),
                        )
                    }
                }
            }
        }
    }
}

internal fun highlightMatch(
    text: String,
    rawQuery: String,
    markBg: Color,
    markFg: Color,
): AnnotatedString {
    val q = rawQuery.trim()
    if (q.isEmpty()) return AnnotatedString(text)
    val lower = text.lowercase()
    val idx = lower.indexOf(q.lowercase())
    if (idx < 0) return AnnotatedString(text)
    val start = max(0, idx - 36)
    return buildAnnotatedString {
        if (start > 0) append("…")
        append(text.substring(start, idx))
        withStyle(SpanStyle(background = markBg, color = markFg, fontWeight = FontWeight.SemiBold)) {
            append(text.substring(idx, idx + q.length))
        }
        append(text.substring(idx + q.length))
    }
}
