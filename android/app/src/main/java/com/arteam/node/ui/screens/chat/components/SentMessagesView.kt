package com.arteam.node.ui.screens.chat.components

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale

/**
 * Exact Web Bloom full-screen Sent View (`webview/src/themes/bloom/sent.css`):
 * - Full-screen `--bg` backdrop
 * - Top bar: `44dp` circular `--pane` Back button + bold title + `--sel` count pill
 * - `24dp` `--sel` message cards (up to 5 lines + image badge + bottom-right date)
 * - Bottom-right `56dp` Search FAB morphing into a `28dp` `--pane` search pill
 * - Right-swipe finger-tracking gesture dismisses back to Chat
 */
@Composable
internal fun SentMessagesView(
    sentMessages: List<ChatMessage>,
    onJumpToMessage: (String) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val density = LocalDensity.current
    val dismissThresholdPx = with(density) { 84.dp.toPx() }
    val fadeRangePx = with(density) { 260.dp.toPx() }
    var searchOpen by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var dragOffsetX by remember { mutableFloatStateOf(0f) }
    val focusRequester = remember { FocusRequester() }

    BackHandler(enabled = true) {
        if (searchOpen) {
            query = ""
            searchOpen = false
        } else {
            onDismiss()
        }
    }

    val filtered = remember(sentMessages, query) {
        val q = query.trim().lowercase()
        val ordered = sentMessages.asReversed()
        if (q.isEmpty()) ordered else ordered.filter { it.content.lowercase().contains(q) }
    }

    LaunchedEffect(searchOpen) {
        if (searchOpen) runCatching { focusRequester.requestFocus() }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .graphicsLayer {
                translationX = dragOffsetX
                alpha = (1f - (dragOffsetX / fadeRangePx)).coerceIn(0.35f, 1f)
            }
            .background(bloom.bg)
            .pointerInput(dismissThresholdPx) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val slop = viewConfiguration.touchSlop
                    var totalDx = 0f
                    var totalDy = 0f
                    var lockedRight = false
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (lockedRight && dragOffsetX >= dismissThresholdPx) {
                                onDismiss()
                            }
                            dragOffsetX = 0f
                            break
                        }
                        val delta = change.positionChange()
                        if (!lockedRight) {
                            if (change.isConsumed) break
                            totalDx += delta.x
                            totalDy += delta.y
                            if (abs(totalDy) > slop && abs(totalDy) >= abs(totalDx)) break
                            if (totalDx < -slop) break
                            if (totalDx > slop && abs(totalDx) > abs(totalDy)) {
                                lockedRight = true
                                change.consume()
                                dragOffsetX = (totalDx - slop).coerceAtLeast(0f)
                            }
                        } else {
                            change.consume()
                            dragOffsetX = (dragOffsetX + delta.x).coerceAtLeast(0f)
                        }
                    }
                    dragOffsetX = 0f
                }
            },
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .navigationBarsPadding(),
        ) {
            // Bloom Sent Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                val backInteraction = remember { MutableInteractionSource() }
                Surface(
                    onClick = onDismiss,
                    interactionSource = backInteraction,
                    shape = CircleShape,
                    color = bloom.pane,
                    modifier = Modifier.size(44.dp).bloomPressScale(backInteraction, 0.90f),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = "返回对话",
                            tint = bloom.ink,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
                Text(
                    text = "已发送",
                    fontSize = 21.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = (-0.3).sp,
                    color = bloom.ink,
                )
                Surface(
                    shape = CircleShape,
                    color = bloom.sel,
                ) {
                    Text(
                        text = "${filtered.size}",
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = bloom.selink,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                    )
                }
            }

            if (filtered.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = if (query.isBlank()) "此会话还没有已发送消息" else "没有匹配「$query」的已发送消息",
                        style = MaterialTheme.typography.bodyMedium,
                        color = bloom.dim,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(filtered, key = { it.id }) { msg ->
                        val cardInteraction = remember { MutableInteractionSource() }
                        Surface(
                            onClick = { onJumpToMessage(msg.id) },
                            interactionSource = cardInteraction,
                            shape = RoundedCornerShape(24.dp),
                            color = bloom.sel,
                            contentColor = bloom.selink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .bloomPressScale(cardInteraction, 0.97f),
                        ) {
                            Column(
                                modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = msg.content.ifBlank { "[图片消息]" },
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = bloom.selink,
                                    maxLines = 5,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    if (msg.images.isNotEmpty()) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Icon(Icons.Rounded.Image, contentDescription = null, tint = bloom.selink.copy(alpha = 0.72f), modifier = Modifier.size(14.dp))
                                            Text(
                                                "${msg.images.size} 张图片",
                                                fontSize = 11.5.sp,
                                                color = bloom.selink.copy(alpha = 0.72f),
                                            )
                                        }
                                    } else {
                                        Spacer(Modifier.size(1.dp))
                                    }
                                    if (msg.timestamp > 0L) {
                                        Text(
                                            text = formatDate(msg.timestamp),
                                            fontSize = 11.5.sp,
                                            color = bloom.selink.copy(alpha = 0.65f),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Bottom-right Bloom Search FAB <-> `28dp` `--pane` search pill
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 16.dp, vertical = 16.dp),
            contentAlignment = Alignment.BottomEnd,
        ) {
            AnimatedContent(
                targetState = searchOpen,
                transitionSpec = {
                    (scaleIn(tween(300, easing = BloomEase), initialScale = 0.85f) + fadeIn(tween(180))) togetherWith
                        (scaleOut(tween(160), targetScale = 0.85f) + fadeOut(tween(140)))
                },
                label = "sent_search_morph",
            ) { open ->
                if (!open) {
                    val searchFabInteraction = remember { MutableInteractionSource() }
                    Surface(
                        onClick = { searchOpen = true },
                        interactionSource = searchFabInteraction,
                        shape = CircleShape,
                        color = bloom.accent,
                        contentColor = bloom.on,
                        shadowElevation = 6.dp,
                        modifier = Modifier.size(56.dp).bloomPressScale(searchFabInteraction, 0.91f),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Search, contentDescription = "筛选已发送消息", tint = bloom.on, modifier = Modifier.size(23.dp))
                        }
                    }
                } else {
                    Surface(
                        shape = RoundedCornerShape(28.dp),
                        color = bloom.pane,
                        shadowElevation = 6.dp,
                        modifier = Modifier.fillMaxWidth().height(54.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Rounded.Search, contentDescription = null, tint = bloom.dim, modifier = Modifier.size(20.dp))
                            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                                if (query.isEmpty()) {
                                    Text("筛选已发送消息…", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                                }
                                BasicTextField(
                                    value = query,
                                    onValueChange = { query = it },
                                    singleLine = true,
                                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                                    cursorBrush = SolidColor(bloom.accent),
                                    modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                                )
                            }
                            IconButton(
                                onClick = {
                                    if (query.isNotEmpty()) query = "" else searchOpen = false
                                },
                                modifier = Modifier.size(36.dp),
                            ) {
                                Icon(Icons.Rounded.Close, contentDescription = "关闭搜索", tint = bloom.dim, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}
