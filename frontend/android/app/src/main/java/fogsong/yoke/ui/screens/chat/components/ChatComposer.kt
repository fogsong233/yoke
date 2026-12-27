package fogsong.yoke.ui.screens.chat.components

import fogsong.yoke.core.UiText
import fogsong.yoke.ui.screens.chat.stopActions
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.runtime.withFrameNanos
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.offset
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.data.model.composerCommands
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.screens.chat.PendingAttachment
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.bloomPressScale

// Animate the outline, keeping the field at its final width so text never reflows mid-transition.
internal class ComposerShape(private val reveal: Float) : Shape {
    override fun createOutline(size: Size,
        layoutDirection: androidx.compose.ui.unit.LayoutDirection, density: androidx.compose.ui.unit.Density): Outline {
        val radius = with(density) { 28.dp.toPx() }
        val left = (size.width - 2f * radius).coerceAtLeast(0f) * (1f - reveal)
        val outline = BloomShape(28.dp).createOutline(Size(size.width - left, size.height), layoutDirection, density)
        if (left > 0f && outline is Outline.Generic) outline.path.translate(Offset(left, 0f))
        return outline
    }
}

@Composable
internal fun FocusMountedField(requester: FocusRequester, open: Boolean, focused: Boolean) {
    val keyboard = LocalSoftwareKeyboardController.current
    val manager = LocalFocusManager.current
    LaunchedEffect(open, requester) {
        if (open) {
            withFrameNanos {}
            requester.requestFocus()
            withFrameNanos {}
            keyboard?.show()
        } else if (focused) {
            manager.clearFocus()
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposer(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    draft: String,
    attachments: List<PendingAttachment>,
    quotedMessage: ChatMessage?,
    memberAgent: AgentInfo? = null,
    recipientId: String? = null,
    onSelectRecipient: (String?) -> Unit = {},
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
    inputTransition: Modifier = Modifier,
) {
    val bloom = LocalBloomColors.current
    val haptic = LocalHapticFeedback.current
    val selected = workspace.agents.find { it.id == recipientId }
    val targetAgent = selected ?: memberAgent ?: workspace.defaultAgent
    val stops = remember(workspace.agents, workspace.messages, targetAgent) { workspace.stopActions(targetAgent) }
    val busy = stops.any { it.agentId != null }
    val hasContent = draft.isNotBlank() || attachments.isNotEmpty()
    val forceExpanded = expanded || hasContent || quotedMessage != null || recipientId != null
    val focusRequester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    // Keep IME composition and selection for edits. A replacement from a command,
    // mention or restored draft starts a new selection after the inserted text.
    var edit by remember(workspace.id) { mutableStateOf(TextFieldValue(draft, TextRange(draft.length))) }
    val field = if (edit.text == draft) edit else TextFieldValue(draft, TextRange(draft.length))
    if (edit !== field) SideEffect { edit = field }

    BackHandler(enabled = expanded && !hasContent && quotedMessage == null) {
        onExpandedChange(false)
    }

    val reveal by animateFloatAsState(if (forceExpanded) 1f else 0f,
        tween(420, easing = CubicBezierEasing(.2f, .82f, .22f, 1f)), label = "composer_reveal")
    val controls by animateFloatAsState(if (forceExpanded) 1f else 0f,
        if (forceExpanded) tween(180, delayMillis = 90) else tween(110), label = "composer_controls")
    val write by animateFloatAsState(if (forceExpanded) 0f else 1f,
        if (forceExpanded) tween(160) else tween(160, delayMillis = 250), label = "composer_write")
    // The chat viewport already consumes the IME. Both states share one bottom-end anchor.
    Box(
        modifier = modifier.fillMaxWidth().navigationBarsPadding()
            .padding(horizontal = lerp(16.dp, 10.dp, reveal))
            .padding(top = 5.dp, bottom = lerp(16.dp, 8.dp, reveal)),
        contentAlignment = Alignment.BottomEnd,
    ) {
        Box(inputTransition.fillMaxWidth(), contentAlignment = Alignment.BottomEnd) {
            if (!forceExpanded || write > 0f) {
                // Bloom `ui-idle`: Stop pill split left + `56dp` circular Write FAB (long-press refreshes!)
                Row(
                    modifier = Modifier.graphicsLayer { alpha = write },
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
                            .graphicsLayer {
                                rotationZ = -35f * (1f - write)
                                scaleX = .62f + .38f * write
                                scaleY = scaleX
                            }
                            .bloomPressScale(fabInteraction, 0.91f)
                            .clip(CircleShape)
                            .background(bloom.accent)
                            .combinedClickable(
                                enabled = !forceExpanded,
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
            }
            if (forceExpanded || reveal > 0f) {
                val commands = state.composerCommands(workspace)
                val showSlash = draft.startsWith("/") && draft.none { it.isWhitespace() } && commands.isNotEmpty()
                val cursor = field.selection.start
                val prefix = draft.take(cursor)
                val mention = prefix.substringAfterLast('@', "")
                val at = prefix.lastIndexOf('@')
                val matchesMention = if (field.selection.collapsed && at >= 0 && (at == 0 || draft[at - 1].isWhitespace()) && mention.none { it.isWhitespace() }) {
                    workspace.agents.filter { it.name.startsWith(mention, ignoreCase = true) }
                } else emptyList()
                val showMention = matchesMention.isNotEmpty() && workspace.agents.size > 1

                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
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
                                    onClick = {
                                        val body = draft.removeRange(at, cursor)
                                        edit = TextFieldValue(body, TextRange(at))
                                        onSelectRecipient(agent.id)
                                        onDraftChange(body)
                                        focusRequester.requestFocus()
                                    },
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

                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        stops.forEach { stop ->
                            val all = stop.agentId == null
                            ComposerAction(if (all) "stop_all" else "stop", stop.label,
                                if (all) bloom.mix(bloom.error, bloom.pane, .14f) else bloom.error,
                                if (all) bloom.error else bloom.pane, true, 40, Modifier.padding(bottom = 8.dp).graphicsLayer { alpha = controls }) {
                                onStop(stop.agentId)
                            }
                        }
                        Surface(
                            shape = ComposerShape(reveal),
                            color = bloom.mix(bloom.pane, bloom.accent, reveal),
                            shadowElevation = 6.dp * reveal,
                            border = BorderStroke(
                                width = if (focused) 2.dp else 1.dp,
                                color = if (focused) bloom.accent else bloom.rule,
                            ),
                            modifier = Modifier.weight(1f).graphicsLayer { alpha = 1f - write },
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 56.dp)
                                    .graphicsLayer {
                                        alpha = controls
                                        translationX = (1f - controls) * 12.dp.toPx()
                                    }
                                    .padding(6.dp),
                                verticalAlignment = Alignment.Bottom,
                            ) {
                                IconButton(onClick = onPickImages, modifier = Modifier.size(44.dp)) {
                                    BloomArtIcon("attach", size = 24.dp, tint = bloom.dim)
                                }

                                if (recipientId != null) {
                                    Surface(
                                        onClick = { onSelectRecipient(null) },
                                        shape = BloomShape(14.dp),
                                        color = if (selected != null) bloom.sel else bloom.soft,
                                        modifier = Modifier.padding(end = 3.dp, bottom = 5.dp),
                                    ) {
                                        Row(
                                            Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Text(
                                                text = "@${selected?.name ?: recipientId}",
                                                color = if (selected != null) bloom.selink else bloom.error,
                                                fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                                modifier = Modifier.widthIn(max = 78.dp),
                                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                                            )
                                            BloomArtIcon("close", size = 14.dp, tint = bloom.selink)
                                        }
                                    }
                                } else if (memberAgent != null) {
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
                                            modifier = Modifier.widthIn(max = 64.dp).padding(horizontal = 6.dp, vertical = 4.dp),
                                            maxLines = 1, overflow = TextOverflow.Ellipsis,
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
                                            recipientId != null || memberAgent != null -> UiText.message
                                            targetAgent != null -> if (busy) UiText.to_agent(targetAgent.name) else UiText.message_agent(targetAgent.name)
                                            else -> UiText.message_or_for_commands
                                        }
                                        Text(hint, maxLines = 1, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 16.sp), color = bloom.mute)
                                    }
                                    FocusMountedField(focusRequester, expanded, focused)
                                    BasicTextField(
                                        readOnly = !forceExpanded,
                                        value = field,
                                        onValueChange = { next ->
                                            val textChanged = edit.text != next.text
                                            edit = next
                                            if (textChanged) onDraftChange(next.text)
                                        },
                                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontSize = 16.sp),
                                        cursorBrush = SolidColor(bloom.accent),
                                        maxLines = 6,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .focusRequester(focusRequester)
                                            .onFocusChanged { focused = it.isFocused },
                                    )
                                }

                                val canSend = hasContent && !sending && (recipientId == null || selected != null)
                                if (busy) {
                                    ComposerAction("queue", UiText.queue_send_after_the_current_response,
                                        if (canSend) bloom.ink.copy(alpha = .08f) else Color.Transparent,
                                        if (canSend) bloom.ink else bloom.mute, canSend, 36,
                                        Modifier.padding(end = 4.dp, bottom = 4.dp), onQueue)
                                }
                                ComposerAction("send", if (busy) UiText.steer_add_to_the_current_task_now else UiText.send_send_immediately,
                                    if (canSend) bloom.accent else Color.Transparent,
                                    if (canSend) bloom.on else bloom.mute, canSend, 44) {
                                    if (busy) onSteer() else onSend()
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

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun ComposerAction(
    icon: String, label: String, background: Color, foreground: Color,
    enabled: Boolean, size: Int, modifier: Modifier = Modifier, onClick: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val interaction = remember { MutableInteractionSource() }
    val fill by androidx.compose.animation.animateColorAsState(background, tween(140), label = "action_fill")
    val ink by androidx.compose.animation.animateColorAsState(foreground, tween(140), label = "action_ink")
    Box(modifier.size(size.dp).bloomPressScale(interaction, .92f)
        .clip(BloomShape((size / 2).dp)).background(fill)
        .semantics { contentDescription = label }
        .combinedClickable(interactionSource = interaction, indication = null, enabled = enabled,
            onLongClick = { android.widget.Toast.makeText(context, label, android.widget.Toast.LENGTH_SHORT).show() },
            onClick = onClick), contentAlignment = Alignment.Center) {
        BloomArtIcon(icon, size = if (icon == "send") 23.dp else 19.dp, tint = ink,
            modifier = if (icon == "send") Modifier.offset(x = 1.dp) else Modifier)
    }
}
