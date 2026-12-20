package com.arteam.node.ui.screens.chat.components

import com.arteam.node.ui.screens.chat.stopActions
import android.net.Uri
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomArtIcon
import com.arteam.node.ui.screens.chat.PendingAttachment
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomPressScale

/**
 * Exact Web Bloom `.input-area` (`WorkspaceUI.tsx` + `styles.css`):
 * - Idle (`ui-idle`): `56dp` circular `--accent` FAB (`Art.tsx#edit`), tap opens composer,
 *   **LONG-PRESS triggers Refresh/Reload**! When busy, a red `stop_all` pill splits to its left.
 * - Expanded (`!floating`): `.ui-interrupts` Stop pill floats cleanly ABOVE `.input-row`;
 *   `.input-row` has exact `attach`, optional `@member` auto-mention tag, `BasicTextField`,
 *   optional `queue` button when busy, and primary `send` button!
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposer(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    draft: String,
    attachments: List<PendingAttachment>,
    quotedMessage: ChatMessage?,
    memberAgent: AgentInfo? = null,
    sending: Boolean,
    expanded: Boolean = false,
    onExpandedChange: (Boolean) -> Unit = {},
    onRefreshFab: () -> Unit = {},
    onDraftChange: (String) -> Unit,
    onClearQuote: () -> Unit,
    onPickImages: () -> Unit,
    onRemoveAttachment: (PendingAttachment) -> Unit,
    onSend: () -> Unit,
    onSteer: () -> Unit,
    onQueue: () -> Unit = onSend,
    onStop: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val mentionName = draft.takeIf { it.startsWith("@") }?.drop(1)?.takeWhile { !it.isWhitespace() }
    val targetAgent = workspace.agents.find { it.name.equals(mentionName, ignoreCase = true) }
        ?: memberAgent ?: workspace.defaultAgent
    val stops = remember(workspace.agents, workspace.messages, targetAgent) { workspace.stopActions(targetAgent) }
    val busy = stops.any { it.agentId != null }
    val hasContent = draft.isNotBlank() || attachments.isNotEmpty()
    val forceExpanded = expanded || hasContent || quotedMessage != null
    val focusRequester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }

    BackHandler(enabled = expanded && !hasContent && quotedMessage == null) {
        onExpandedChange(false)
    }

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
                // Bloom `ui-idle`: Stop pill split left + `56dp` circular Write FAB (long-press refreshes!)
                Row(
                    modifier = Modifier.padding(end = 16.dp, bottom = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    AnimatedVisibility(
                        visible = stops.isNotEmpty(),
                        enter = slideInHorizontally(tween(420, easing = BloomEase)) { it + 48 } +
                            scaleIn(tween(420, easing = BloomEase), initialScale = 0.35f) +
                            fadeIn(tween(220)),
                        exit = slideOutHorizontally(tween(220)) { it + 32 } +
                            scaleOut(tween(200), targetScale = 0.4f) +
                            fadeOut(tween(160)),
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            stops.forEach { stop ->
                                val stopInteraction = remember { MutableInteractionSource() }
                                Surface(
                                    onClick = { onStop(stop.agentId) },
                                    interactionSource = stopInteraction,
                                    shape = CircleShape,
                                    color = bloom.mix(bloom.error, bloom.pane, 0.16f),
                                    shadowElevation = 4.dp,
                                    modifier = Modifier
                                        .size(44.dp)
                                        .bloomPressScale(stopInteraction, 0.90f),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        BloomArtIcon(
                                            name = if (stop.agentId == null) "stop_all" else "stop",
                                            size = 21.dp,
                                            tint = bloom.error,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    val fabInteraction = remember { MutableInteractionSource() }
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .bloomPressScale(fabInteraction, 0.91f)
                            .clip(CircleShape)
                            .background(bloom.accent)
                            .combinedClickable(
                                interactionSource = fabInteraction,
                                indication = null,
                                onClick = { onExpandedChange(true) },
                                onLongClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onRefreshFab()
                                },
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        BloomArtIcon("edit", size = 26.dp, tint = bloom.on)
                    }
                }
            } else {
                // Expanded Bloom Composer: `.ui-interrupts` ABOVE `.input-row`, NO artificial down-arrow button!
                val commands = state.hostById(workspace.hostId)?.commands.orEmpty().ifEmpty { state.commands }
                val showSlash = draft.startsWith("/") && draft.none { it.isWhitespace() } && commands.isNotEmpty()
                val mention = draft.substringAfterLast('@', "")
                val at = draft.lastIndexOf('@')
                val matchesMention = if (at >= 0 && (at == 0 || draft[at - 1].isWhitespace()) && mention.none { it.isWhitespace() }) {
                    workspace.agents.filter { it.name.startsWith(mention, ignoreCase = true) }
                } else emptyList()
                val showMention = matchesMention.isNotEmpty() && workspace.agents.size > 1

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(bloom.pane)
                        .padding(horizontal = 11.dp, vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    // `.ui-interrupts` floating cleanly above `.input-row` when busy (exact `WorkspaceUI.tsx:1487`!)
                    AnimatedVisibility(visible = stops.isNotEmpty()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                        ) {
                            stops.forEach { stop ->
                                Surface(
                                    onClick = { onStop(stop.agentId) },
                                    shape = BloomShape(16.dp),
                                    color = bloom.mix(bloom.error, bloom.pane, 0.14f),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        BloomArtIcon(
                                            name = if (stop.agentId == null) "stop_all" else "stop",
                                            size = 16.dp,
                                            tint = bloom.error,
                                        )
                                        Text(
                                            text = stop.label,
                                            fontSize = 12.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = bloom.error,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Slash commands
                    AnimatedVisibility(
                        visible = showSlash,
                        enter = expandVertically(tween(220, easing = BloomEase)) + fadeIn(tween(150)),
                        exit = shrinkVertically(tween(160)) + fadeOut(tween(120)),
                    ) {
                        val query = draft.removePrefix("/").lowercase()
                        val matches = remember(query, commands) {
                            commands.filter { it.name.lowercase().startsWith(query) }.distinctBy { it.name }
                        }
                        if (matches.isNotEmpty()) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                items(matches, key = { it.name }) { cmd ->
                                    Surface(
                                        onClick = { onDraftChange("/${cmd.name} ") },
                                        shape = BloomShape(18.dp),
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

                    // @mention popup
                    AnimatedVisibility(visible = showMention) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            matchesMention.forEach { agent ->
                                Surface(
                                    onClick = { onDraftChange(draft.take(at + 1) + agent.name + " ") },
                                    shape = BloomShape(18.dp),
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

                    // Quote preview bar
                    AnimatedVisibility(visible = quotedMessage != null) {
                        quotedMessage?.let { qm ->
                            Surface(
                                shape = BloomShape(18.dp),
                                color = bloom.soft,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(start = 12.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    BloomArtIcon("reply", size = 16.dp, tint = bloom.accent)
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
                                        BloomArtIcon("close", size = 15.dp, tint = bloom.dim)
                                    }
                                }
                            }
                        }
                    }

                    // Attachments strip
                    AnimatedVisibility(visible = attachments.isNotEmpty()) {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(attachments, key = { it.uri.toString() }) { att ->
                                Surface(shape = BloomShape(16.dp), color = bloom.soft) {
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
                                            BloomArtIcon("close", size = 13.dp, tint = bloom.dim)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Exact `.input-row`: `28dp` `--pane` capsule with `2dp` `--accent` focus ring
                    Surface(
                        shape = BloomShape(24.dp),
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
                                .heightIn(min = 54.dp)
                                .padding(horizontal = 3.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            if (!workspace.task) {
                                IconButton(onClick = onPickImages, modifier = Modifier.size(44.dp)) {
                                    BloomArtIcon("attach", size = 24.dp, tint = bloom.dim)
                                }
                            } else {
                                Spacer(Modifier.width(10.dp))
                            }

                            if (memberAgent != null) {
                                Surface(
                                    shape = BloomShape(12.dp),
                                    color = bloom.sel,
                                    modifier = Modifier.padding(end = 6.dp, bottom = 8.dp),
                                ) {
                                    Text(
                                        text = "@${memberAgent.name}",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = bloom.selink,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                    )
                                }
                            }

                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp, max = 144.dp)
                                    .padding(vertical = 9.dp, horizontal = 4.dp),
                                contentAlignment = Alignment.CenterStart,
                            ) {
                                if (draft.isEmpty()) {
                                    val hint = when {
                                        memberAgent != null -> "Message"
                                        targetAgent != null -> "${if (busy) "To" else "Message"} ${targetAgent.name}"
                                        else -> "Message, or / for commands"
                                    }
                                    Text(hint, maxLines = 1, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 16.sp), color = bloom.mute)
                                }
                                BasicTextField(
                                    value = draft,
                                    onValueChange = onDraftChange,
                                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontSize = 16.sp),
                                    cursorBrush = SolidColor(bloom.accent),
                                    maxLines = 6,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .focusRequester(focusRequester)
                                        .onFocusChanged { focused = it.isFocused },
                                )
                            }

                            // Queue button when busy & has content (`Art.tsx#queue`)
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
                                        BloomArtIcon("queue", size = 19.dp, tint = bloom.ink)
                                    }
                                }
                            }

                            // Primary Send / Steer circle (`Art.tsx#send` with `bloom-sprout`)
                            val canSend = hasContent && !sending
                            val primaryScale by animateFloatAsState(
                                targetValue = if (canSend) 1f else 0.94f,
                                animationSpec = tween(320, easing = BloomEase),
                                label = "bloom_primary_scale",
                            )
                            val primaryRotate by animateFloatAsState(
                                targetValue = if (canSend) -8f else 0f,
                                animationSpec = tween(320, easing = BloomEase),
                                label = "bloom_primary_rot",
                            )
                            val sendInteraction = remember { MutableInteractionSource() }
                            Surface(
                                onClick = { if (busy) onSteer() else onSend() },
                                enabled = canSend,
                                interactionSource = sendInteraction,
                                shape = CircleShape,
                                color = if (canSend) bloom.accent else Color.Transparent,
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
                                    BloomArtIcon(
                                        name = "send",
                                        size = 24.dp,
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

internal fun resolveDisplayName(context: android.content.Context, uri: Uri): String? = runCatching {
    context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        val col = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
        if (col >= 0 && c.moveToFirst()) c.getString(col) else null
    }
}.getOrNull()
