package com.arteam.node.ui.screens.chat.components

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomAttachIcon
import com.arteam.node.ui.components.BloomQueueIcon
import com.arteam.node.ui.components.BloomSendIcon
import com.arteam.node.ui.components.BloomStopAllIcon
import com.arteam.node.ui.screens.chat.PendingAttachment
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale

/**
 * Exact Web Bloom floating Idle FAB <-> `28dp` `--pane` Composer Capsule:
 * - Reading state (`!expanded` & empty draft/attachments/quote): floating `56dp` circular accent FAB at bottom-end,
 *   plus a `bloom-split` `44dp` red Stop circle to its left when busy.
 * - Composing state: floating `28dp` `--pane` capsule with `bloom-rise` entrance, `2dp` `--accent` focus ring,
 *   attach button, optional Queue button when busy, and primary Send/Steer/Stop button with `bloom-sprout` animation.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatComposer(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    draft: String,
    attachments: List<PendingAttachment>,
    quotedMessage: ChatMessage?,
    sending: Boolean,
    expanded: Boolean = true,
    onExpandedChange: (Boolean) -> Unit = {},
    onDraftChange: (String) -> Unit,
    onClearQuote: () -> Unit,
    onPickImages: () -> Unit,
    onRemoveAttachment: (PendingAttachment) -> Unit,
    onSend: () -> Unit,
    onSteer: () -> Unit,
    onQueue: () -> Unit = onSend,
    onStop: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val busy = workspace.isBusy
    val hasContent = draft.isNotBlank() || attachments.isNotEmpty()
    val forceExpanded = expanded || hasContent || quotedMessage != null
    val focusRequester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }

    LaunchedEffect(forceExpanded) {
        if (forceExpanded && expanded && draft.isEmpty() && attachments.isEmpty()) {
            runCatching { focusRequester.requestFocus() }
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding(),
        contentAlignment = Alignment.BottomEnd,
    ) {
        AnimatedContent(
            targetState = forceExpanded,
            transitionSpec = {
                if (targetState) {
                    (slideInVertically(tween(340, easing = BloomEase)) { it / 3 } +
                        scaleIn(tween(340, easing = BloomEase), initialScale = 0.94f) +
                        fadeIn(tween(200))) togetherWith
                        (scaleOut(tween(160), targetScale = 0.72f) + fadeOut(tween(140)))
                } else {
                    (scaleIn(tween(320, easing = BloomEase), initialScale = 0.72f) + fadeIn(tween(180))) togetherWith
                        (slideOutVertically(tween(220)) { it / 3 } + fadeOut(tween(150)))
                }
            },
            label = "bloom_composer_morph",
        ) { isExpanded ->
            if (!isExpanded) {
                // Bloom Reading / Idle State (`ui-idle`): Stop split button + 56dp floating Write FAB
                Row(
                    modifier = Modifier.padding(end = 16.dp, bottom = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    AnimatedVisibility(
                        visible = busy,
                        enter = slideInHorizontally(tween(420, easing = BloomEase)) { it + 48 } +
                            scaleIn(tween(420, easing = BloomEase), initialScale = 0.35f) +
                            fadeIn(tween(220)),
                        exit = slideOutHorizontally(tween(220)) { it + 32 } +
                            scaleOut(tween(200), targetScale = 0.4f) +
                            fadeOut(tween(160)),
                    ) {
                        val stopInteraction = remember { MutableInteractionSource() }
                        Surface(
                            onClick = onStop,
                            interactionSource = stopInteraction,
                            shape = CircleShape,
                            color = bloom.mix(bloom.error, bloom.pane, 0.16f),
                            shadowElevation = 4.dp,
                            modifier = Modifier
                                .size(46.dp)
                                .bloomPressScale(stopInteraction, 0.90f),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                BloomStopAllIcon(size = 20.dp, tint = bloom.error)
                            }
                        }
                    }

                    val fabInteraction = remember { MutableInteractionSource() }
                    Surface(
                        onClick = { onExpandedChange(true) },
                        interactionSource = fabInteraction,
                        shape = CircleShape,
                        color = bloom.accent,
                        contentColor = bloom.on,
                        shadowElevation = 6.dp,
                        modifier = Modifier
                            .size(56.dp)
                            .bloomPressScale(fabInteraction, 0.91f),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                Icons.Rounded.Edit,
                                contentDescription = "写消息",
                                tint = bloom.on,
                                modifier = Modifier.size(23.dp),
                            )
                        }
                    }
                }
            } else {
                // Bloom Expanded Floating `28dp` `--pane` Composer Capsule
                val showSlash = draft.startsWith("/") && ' ' !in draft && state.commands.isNotEmpty()
                val showMention = draft.endsWith("@") && workspace.agents.size > 1

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    // Slash command suggestions in Bloom `18dp` `--soft` pills
                    AnimatedVisibility(
                        visible = showSlash,
                        enter = expandVertically(tween(220, easing = BloomEase)) + fadeIn(tween(150)),
                        exit = shrinkVertically(tween(160)) + fadeOut(tween(120)),
                    ) {
                        val query = draft.removePrefix("/").lowercase()
                        val matches = remember(query, state.commands) {
                            state.commands.filter { it.name.lowercase().startsWith(query) }.take(6)
                        }
                        if (matches.isNotEmpty()) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                items(matches, key = { it.name }) { cmd ->
                                    Surface(
                                        onClick = { onDraftChange("/${cmd.name} ") },
                                        shape = RoundedCornerShape(18.dp),
                                        color = bloom.soft,
                                    ) {
                                        Text(
                                            text = "/${cmd.name}",
                                            style = MaterialTheme.typography.labelMedium,
                                            fontWeight = FontWeight.Medium,
                                            color = bloom.strong,
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // @mention pills
                    AnimatedVisibility(visible = showMention) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            workspace.agents.forEach { agent ->
                                Surface(
                                    onClick = { onDraftChange(draft + agent.name + " ") },
                                    shape = RoundedCornerShape(18.dp),
                                    color = bloom.sel,
                                ) {
                                    Text(
                                        text = "@${agent.name}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = bloom.selink,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                    )
                                }
                            }
                        }
                    }

                    // Quoted message preview strip
                    AnimatedVisibility(visible = quotedMessage != null) {
                        quotedMessage?.let { qm ->
                            Surface(
                                shape = RoundedCornerShape(18.dp),
                                color = bloom.soft,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(start = 12.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(Icons.Rounded.FormatQuote, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.accent)
                                    Spacer(Modifier.width(7.dp))
                                    Text(
                                        text = qm.content.replace('\n', ' '),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = bloom.dim,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    IconButton(onClick = onClearQuote, modifier = Modifier.size(26.dp)) {
                                        Icon(Icons.Rounded.Close, contentDescription = "取消引用", tint = bloom.dim, modifier = Modifier.size(14.dp))
                                    }
                                }
                            }
                        }
                    }

                    // Attachment preview chips
                    AnimatedVisibility(visible = attachments.isNotEmpty()) {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(attachments, key = { it.uri.toString() }) { att ->
                                Surface(shape = RoundedCornerShape(16.dp), color = bloom.soft) {
                                    Row(
                                        modifier = Modifier.padding(start = 11.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = att.name,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = bloom.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.widthIn(max = 140.dp),
                                        )
                                        IconButton(onClick = { onRemoveAttachment(att) }, modifier = Modifier.size(22.dp)) {
                                            Icon(Icons.Rounded.Close, contentDescription = "移除附件", tint = bloom.dim, modifier = Modifier.size(14.dp))
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Main floating `28dp` `--pane` capsule with Bloom `2dp` `--accent` focus ring
                    Surface(
                        shape = RoundedCornerShape(28.dp),
                        color = bloom.pane,
                        shadowElevation = 6.dp,
                        border = BorderStroke(
                            width = if (focused) 2.dp else 1.dp,
                            color = if (focused) bloom.accent else bloom.rule,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 56.dp)
                                .padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            if (!workspace.task) {
                                IconButton(onClick = onPickImages, modifier = Modifier.size(42.dp)) {
                                    BloomAttachIcon(size = 20.dp, tint = bloom.dim)
                                }
                            } else {
                                Spacer(Modifier.width(10.dp))
                            }

                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 42.dp, max = 144.dp)
                                    .padding(vertical = 10.dp, horizontal = 4.dp),
                                contentAlignment = Alignment.CenterStart,
                            ) {
                                if (draft.isEmpty()) {
                                    Text(
                                        text = if (busy) "输入内容，可插话或排队…" else "发消息，输入 / 使用命令",
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = bloom.mute,
                                    )
                                }
                                BasicTextField(
                                    value = draft,
                                    onValueChange = onDraftChange,
                                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                                    cursorBrush = SolidColor(bloom.accent),
                                    maxLines = 6,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .focusRequester(focusRequester)
                                        .onFocusChanged { focused = it.isFocused },
                                )
                            }

                            // Collapse chevron when empty and idle (lets user fold straight back to reading FAB)
                            if (!hasContent && !busy && quotedMessage == null) {
                                IconButton(
                                    onClick = { onExpandedChange(false) },
                                    modifier = Modifier.size(40.dp),
                                ) {
                                    Icon(
                                        Icons.Rounded.KeyboardArrowDown,
                                        contentDescription = "收起输入框",
                                        tint = bloom.mute,
                                        modifier = Modifier.size(22.dp),
                                    )
                                }
                            }

                            // Queue button when busy & has content (exact Web Bloom `queue` button!)
                            AnimatedVisibility(
                                visible = busy && hasContent && !sending,
                                enter = scaleIn(tween(280, easing = BloomEase), initialScale = 0.55f) + fadeIn(tween(160)),
                                exit = scaleOut(tween(160), targetScale = 0.55f) + fadeOut(tween(120)),
                            ) {
                                val queueInteraction = remember { MutableInteractionSource() }
                                Surface(
                                    onClick = onQueue,
                                    interactionSource = queueInteraction,
                                    shape = CircleShape,
                                    color = bloom.ink.copy(alpha = 0.08f),
                                    modifier = Modifier
                                        .padding(end = 4.dp, bottom = 3.dp)
                                        .size(38.dp)
                                        .bloomPressScale(queueInteraction, 0.90f),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        BloomQueueIcon(size = 18.dp, tint = bloom.ink)
                                    }
                                }
                            }

                            // Primary action circle (Send / Steer / Stop) with `bloom-sprout` animation
                            val showStop = busy && !hasContent && !sending
                            val canSend = hasContent && !sending
                            val primaryScale by animateFloatAsState(
                                targetValue = if (canSend || showStop) 1f else 0.86f,
                                animationSpec = tween(320, easing = BloomEase),
                                label = "bloom_primary_scale",
                            )
                            val primaryRotate by animateFloatAsState(
                                targetValue = if (canSend || showStop) 0f else -24f,
                                animationSpec = tween(320, easing = BloomEase),
                                label = "bloom_primary_rot",
                            )
                            val sendInteraction = remember { MutableInteractionSource() }
                            Surface(
                                onClick = {
                                    when {
                                        showStop -> onStop()
                                        busy && canSend -> onSteer()
                                        canSend -> onSend()
                                    }
                                },
                                enabled = showStop || canSend,
                                interactionSource = sendInteraction,
                                shape = CircleShape,
                                color = when {
                                    showStop -> bloom.mix(bloom.error, bloom.pane, 0.16f)
                                    canSend -> bloom.accent
                                    else -> bloom.soft
                                },
                                modifier = Modifier
                                    .size(44.dp)
                                    .graphicsLayer {
                                        scaleX = primaryScale
                                        scaleY = primaryScale
                                        rotationZ = primaryRotate
                                    }
                                    .bloomPressScale(sendInteraction, 0.90f),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    if (showStop) {
                                        BloomStopAllIcon(size = 20.dp, tint = bloom.error)
                                    } else {
                                        BloomSendIcon(
                                            size = 20.dp,
                                            tint = if (canSend) bloom.on else bloom.mute,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

internal fun resolveDisplayName(context: android.content.Context, uri: Uri): String? = runCatching {
    context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        val col = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
        if (col >= 0 && c.moveToFirst()) c.getString(col) else null
    }
}.getOrNull()
