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
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.graphics.TransformOrigin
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
 * Exact math ported 1:1 from `webview/src/ui/navigation/pull.ts` and `SentMessages.tsx`.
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

/**
 * Exact Web Bloom FLIP Same-Position "任意门" Sent View (`SentMessages.tsx` + `landing.ts` + `sent.css`):
 * - Opens anchored to the EXACT screen Y of the chat user bubble under your finger (`SentPortalSnapshot`)
 *   and smoothly FLIP-morphs every visible user bubble in-place from `25/25/25/7dp` -> full-width `24dp` card!
 * - Tapping ANY sent card aligns the underlying Chat list to that exact card's screen Y, slides other sent
 *   cards out to the right, and smoothly FLIP-morphs the tapped card straight into its Chat bubble (`24dp -> 7dp`)!
 * - Bottom-right `56dp` Search FAB morphs via horizontal clip-reveal into a `28dp` `--pane` search field;
 *   long-pressing the FAB triggers refresh/load-earlier!
 */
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
    liveChatUserRects: Map<String, Rect>,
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

    // Opening FLIP progress 0f -> 1f
    val openProgress = remember { Animatable(if (portal != null) 0f else 1f) }
    val bgAlpha = remember { Animatable(0f) }
    val headerProgress = remember { Animatable(0f) }
    val fabProgress = remember { Animatable(0f) }

    // Returning-via-tap FLIP state ("点击别的也是自然同位置的划出")
    var returningId by remember { mutableStateOf<String?>(null) }
    var returningOriginRect by remember { mutableStateOf<Rect?>(null) }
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

    // Initial same-position scroll alignment + FLIP entrance choreography
    LaunchedEffect(Unit) {
        val itemOffset = if (hasMore) 1 else 0
        if (portal != null && anchorId != null) {
            val idx = sentMessages.indexOfFirst { it.id == anchorId }
            val origin = portal.originRects[anchorId]
            if (idx >= 0 && origin != null) {
                if (listBounds.top <= 0f) withFrameNanos {}
                val listTopPx = if (listBounds.top > 0f) listBounds.top else portal.chatBounds.top
                val desiredTopInListPx = (origin.top - listTopPx).coerceAtLeast(0f)
                if (idx == 0 && desiredTopInListPx > 0f) {
                    landingTopDp = with(density) { desiredTopInListPx.toDp() } + 4.dp
                }
                if (idx == sentMessages.lastIndex) {
                    val remainingBelowPx = (portal.chatBounds.bottom - origin.bottom).coerceAtLeast(0f)
                    landingBottomDp = with(density) { remainingBelowPx.toDp() }.coerceAtLeast(96.dp)
                }
                listState.scrollToItem(idx + itemOffset, scrollOffset = (-desiredTopInListPx).toInt())
            }
        } else if (sentMessages.isNotEmpty()) {
            listState.scrollToItem(sentMessages.lastIndex + itemOffset)
        }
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
        returningOriginRect = origin
        scope.launch {
            // Step A: Align underlying Chat LazyColumn & wait one frame so fresh bubble rect is measured before FLIP!
            onAlignChatForJump(msgId, origin.top)
            returnProgress.animateTo(1f, tween(310, easing = SentFlipReturnEase))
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
            .graphicsLayer {
                translationX = overallTx
                alpha = overallAlpha
            }
            .pointerInput(viewWidthPx, isReturning) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    if (isReturning || dismissingRight) return@awaitEachGesture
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
                Surface(shape = RoundedCornerShape(18.dp), color = bloom.sel) {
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
                        start = 16.dp,
                        end = 16.dp,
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
                        val openP = openProgress.value
                        val origin = portal?.originRects?.get(msg.id)
                        val currentRect = cardRects[msg.id]
                        val isTargetReturning = returningId == msg.id
                        val isOtherLeaving = isReturning && !isTargetReturning

                        // Calculate exact FLIP opening or returning transform!
                        var tx = 0f
                        var ty = 0f
                        var sx = 1f
                        var sy = 1f
                        var cardAlpha = 1f
                        var cornerBottomEnd = 24.dp

                        if (isOtherLeaving) {
                            // Exact `sent-others-out`: slide +28% right & fade out!
                            tx = viewWidthPx * 0.28f * retP
                            cardAlpha = (1f - retP * 1.15f).coerceIn(0f, 1f)
                        } else if (isTargetReturning && returningOriginRect != null) {
                            // Morph tapped Sent card smoothly from its own rect into its Chat bubble rect!
                            val src = returningOriginRect!!
                            val dst = liveChatUserRects[msg.id]
                            if (dst != null && dst.width > 0f && dst.height > 0f && src.width > 0f && src.height > 0f) {
                                tx = (dst.left - src.left) * retP
                                ty = (dst.top - src.top) * retP
                                sx = 1f + (dst.width / src.width - 1f) * retP
                                sy = 1f + ((dst.height / src.height).coerceIn(0.4f, 1.4f) - 1f) * retP
                                cornerBottomEnd = (24f - 17f * retP).dp
                                cardAlpha = (1f - ((retP - 0.78f) / 0.22f).coerceIn(0f, 1f))
                            } else {
                                cardAlpha = (1f - retP).coerceIn(0f, 1f)
                            }
                        } else if (openP < 1f && portal != null) {
                            // Opening FLIP (`SentMessages.tsx#drawCards`)!
                            val inv = 1f - openP
                            if (origin != null && currentRect != null && currentRect.width > 0f && currentRect.height > 0f) {
                                // Pinned card: morph smoothly from EXACT chat bubble rect!
                                tx = (origin.left - currentRect.left) * inv
                                ty = (origin.top - currentRect.top) * inv
                                sx = 1f + (origin.width / currentRect.width - 1f) * inv
                                sy = 1f + (min(1.6f, origin.height / currentRect.height) - 1f) * inv
                                val startCorner = 7f + 17f * portal.startPhase
                                cornerBottomEnd = (startCorner + (24f - startCorner) * openP).dp
                                cardAlpha = 1f
                            } else {
                                // Non-pinned card: glide in from left & vertical edge with stagger!
                                val staggerDelay = min(idx * 0.045f, 0.22f)
                                val localP = ((openP - staggerDelay) / (1f - staggerDelay)).coerceIn(0f, 1f)
                                val lInv = 1f - localP
                                tx = -viewWidthPx * 0.55f * lInv
                                ty = (if (origin != null && origin.bottom <= portal.chatBounds.top) -48f else 48f) * lInv
                                sx = 0.88f + 0.12f * localP
                                sy = 0.90f + 0.10f * localP
                                cardAlpha = localP
                            }
                        }

                        val cardShape = RoundedCornerShape(
                            topStart = 24.dp,
                            topEnd = 24.dp,
                            bottomStart = 24.dp,
                            bottomEnd = cornerBottomEnd,
                        )
                        val cardInteraction = remember { MutableInteractionSource() }
                        Surface(
                            onClick = { triggerJumpToCard(msg.id) },
                            interactionSource = cardInteraction,
                            shape = cardShape,
                            color = bloom.sel,
                            contentColor = bloom.selink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .onGloballyPositioned { coords -> cardRects[msg.id] = coords.boundsInRoot() }
                                .graphicsLayer {
                                    transformOrigin = TransformOrigin(0f, 0f)
                                    translationX = tx
                                    translationY = ty
                                    scaleX = sx
                                    scaleY = sy
                                    alpha = cardAlpha
                                }
                                .bloomPressScale(cardInteraction, 0.98f),
                        ) {
                            Column(
                                modifier = Modifier.padding(start = 17.dp, end = 17.dp, top = 14.dp, bottom = 11.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                // Quoted / forwarded preview bar (`sent-quote`)
                                msg.forwardRef?.let { fwd ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .width(3.dp)
                                                .height(28.dp)
                                                .clip(CircleShape)
                                                .background(bloom.accent),
                                        )
                                        Spacer(Modifier.width(9.dp))
                                        Text(
                                            text = highlightMatch(fwd.preview, query, bloom.accent, bloom.on),
                                            fontSize = 12.5.sp,
                                            color = bloom.selink.copy(alpha = 0.85f),
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                if (msg.content.isNotBlank()) {
                                    Text(
                                        text = highlightMatch(msg.content, query, bloom.accent, bloom.on),
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = bloom.selink,
                                        maxLines = 5,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                if (msg.images.isNotEmpty()) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        BloomArtIcon("attach", size = 15.dp, tint = bloom.strong)
                                        Text(
                                            text = msg.images.joinToString(", ") { it.name },
                                            fontSize = 12.sp,
                                            color = bloom.strong,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                Text(
                                    text = buildString {
                                        if (msg.status == MessageStatus.QUEUED) append("Queued · ")
                                        append(formatDate(msg.timestamp))
                                    },
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = bloom.strong,
                                    modifier = Modifier.align(Alignment.End),
                                )
                            }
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
                    shape = RoundedCornerShape(28.dp),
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

private fun highlightMatch(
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
