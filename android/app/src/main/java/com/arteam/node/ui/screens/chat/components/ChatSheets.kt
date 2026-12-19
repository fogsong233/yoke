package com.arteam.node.ui.screens.chat.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Forward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.FormatQuote
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomModelMeter
import com.arteam.node.ui.components.BloomSprite
import com.arteam.node.ui.components.resolveBloomPhase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomSplicedShape

@Composable
internal fun BloomSheetDragHandle() {
    val bloom = LocalBloomColors.current
    Box(
        modifier = Modifier
            .padding(top = 12.dp, bottom = 8.dp)
            .size(width = 38.dp, height = 5.dp)
            .clip(CircleShape)
            .background(bloom.mute.copy(alpha = 0.36f)),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MessageActionSheet(
    message: ChatMessage,
    agents: List<AgentInfo>,
    onCopy: () -> Unit,
    onQuote: () -> Unit,
    onForward: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val targets = remember(agents, message.agentId) { agents.filter { it.id != message.agentId } }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                BloomSheetActionRow(
                    shape = bloomSplicedShape(0, 2, outer = 22.dp, inner = 5.dp),
                    icon = Icons.Rounded.ContentCopy,
                    label = "复制 Markdown 原文",
                    onClick = { onCopy(); onDismiss() },
                )
                BloomSheetActionRow(
                    shape = bloomSplicedShape(1, 2, outer = 22.dp, inner = 5.dp),
                    icon = Icons.Rounded.FormatQuote,
                    label = "引用并回复",
                    onClick = { onQuote(); onDismiss() },
                )
            }
            if (targets.isNotEmpty()) {
                Text(
                    text = "转发给其他 Agent",
                    style = MaterialTheme.typography.labelLarge,
                    color = bloom.accent,
                    modifier = Modifier.padding(start = 6.dp),
                )
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    targets.forEachIndexed { idx, ag ->
                        val shape = bloomSplicedShape(idx, targets.size, outer = 22.dp, inner = 5.dp)
                        Surface(
                            onClick = { onForward(ag.id); onDismiss() },
                            shape = shape,
                            color = bloom.pane,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                BloomSprite(agentName = ag.name, avatar = ag.avatar, size = 28.dp)
                                Column(Modifier.weight(1f)) {
                                    Text(ag.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = bloom.ink)
                                    Text(ag.model.substringAfterLast('/'), style = MaterialTheme.typography.labelSmall, color = bloom.dim)
                                }
                                Icon(Icons.AutoMirrored.Rounded.Forward, contentDescription = null, tint = bloom.dim, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BloomSheetActionRow(
    shape: RoundedCornerShape,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Surface(
        onClick = onClick,
        shape = shape,
        color = bloom.pane,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Icon(icon, contentDescription = null, tint = bloom.accent, modifier = Modifier.size(20.dp))
            Text(label, style = MaterialTheme.typography.bodyLarge, color = bloom.ink)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ManageAgentsSheet(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    onAddAgent: (name: String, model: String, avatar: String, color: String, effort: String?) -> Unit,
    onRemoveAgent: (String) -> Unit,
    onClearContext: (String) -> Unit,
    onCancelWakeup: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val host = state.hostById(workspace.hostId)
    val models = remember(host, state.models) { host?.availableModels(state.models) ?: state.models }
    var adding by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(state.presets.firstOrNull()?.name ?: "Helper") }
    var modelId by remember(models) { mutableStateOf(models.firstOrNull()?.id.orEmpty()) }
    var effort by remember(modelId) { mutableStateOf(models.firstOrNull { it.id == modelId }?.defaultEffort) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "会话 Agents (${workspace.agents.size})",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = bloom.ink,
                    modifier = Modifier.weight(1f),
                )
                if (!workspace.task) {
                    Surface(
                        onClick = { adding = !adding },
                        shape = CircleShape,
                        color = if (adding) bloom.sel else bloom.pane,
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, tint = if (adding) bloom.selink else bloom.accent, modifier = Modifier.size(16.dp))
                            Text(if (adding) "收起" else "添加", style = MaterialTheme.typography.labelLarge, color = if (adding) bloom.selink else bloom.accent)
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                workspace.agents.forEachIndexed { idx, ag ->
                    val shape = bloomSplicedShape(idx, workspace.agents.size, outer = 22.dp, inner = 5.dp)
                    Surface(shape = shape, color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            BloomSprite(
                                agentName = ag.name,
                                avatar = ag.avatar,
                                phase = resolveBloomPhase(ag),
                                size = 34.dp,
                            )
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = ag.name + if (ag.isDefault) " · 默认" else "",
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = bloom.ink,
                                )
                                BloomModelMeter(
                                    model = ag.model + (ag.effort?.let { " · $it" } ?: ""),
                                    contextUsed = ag.context?.tokens,
                                    contextWindow = ag.context?.window,
                                )
                            }
                            ag.wake?.let {
                                TextButton(onClick = { onCancelWakeup(ag.id) }) {
                                    Text("取消唤醒", style = MaterialTheme.typography.labelSmall, color = bloom.accent)
                                }
                            }
                            TextButton(onClick = { onClearContext(ag.id) }) {
                                Text("清上下文", style = MaterialTheme.typography.labelSmall, color = bloom.dim)
                            }
                            if (!ag.isDefault && workspace.agents.size > 1) {
                                IconButton(onClick = { onRemoveAgent(ag.id) }, modifier = Modifier.size(32.dp)) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "移除", tint = bloom.error, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                }
            }

            AnimatedVisibility(visible = adding) {
                Surface(shape = RoundedCornerShape(22.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text("名称") },
                            singleLine = true,
                            shape = RoundedCornerShape(16.dp),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            models.take(10).forEach { m ->
                                FilterChip(selected = modelId == m.id, onClick = { modelId = m.id }, label = { Text(m.label) })
                            }
                        }
                        Button(
                            enabled = name.isNotBlank() && modelId.isNotBlank(),
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                            onClick = {
                                val preset = state.presets.firstOrNull { it.name == name } ?: state.presets.firstOrNull()
                                onAddAgent(name.trim(), modelId, preset?.avatar ?: "✦", preset?.color ?: "#5050D9", effort)
                                adding = false
                            },
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                        ) { Text("添加到会话") }
                    }
                }
            }
        }
    }
}
