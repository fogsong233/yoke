package com.arteam.node.ui.screens.chat.components

import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import com.arteam.node.data.model.ModelOption
import androidx.compose.material3.rememberModalBottomSheetState
import com.arteam.node.ui.components.PendingRemoval
import com.arteam.node.ui.components.RemovalConfirmation
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import com.arteam.node.ui.components.BloomSelectPill
import com.arteam.node.data.model.taskModels
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.model.AgentInfo
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.ChatMessage
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.BloomArtIcon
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
                    iconName = "checklist",
                    label = "复制 Markdown 原文",
                    onClick = { onCopy(); onDismiss() },
                )
                BloomSheetActionRow(
                    shape = bloomSplicedShape(1, 2, outer = 22.dp, inner = 5.dp),
                    iconName = "reply",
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
                                BloomArtIcon("send", size = 18.dp, tint = bloom.dim)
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
    iconName: String,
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
            BloomArtIcon(iconName, size = 20.dp, tint = bloom.accent)
            Text(label, style = MaterialTheme.typography.bodyLarge, color = bloom.ink)
        }
    }
}

internal fun modelChoices(agent: AgentInfo, models: List<ModelOption>): List<ModelOption> {
    val backend = models.find { it.id == agent.model }?.backend ?: when {
        agent.model.startsWith("gpt-") -> "codex"
        agent.model.substringBefore('/') in setOf("agy", "cursor", "qoder") -> agent.model.substringBefore('/')
        else -> "claude"
    }
    return models.filter { it.backend == backend }
}

@Composable
private fun AgentTab(agent: AgentInfo?, label: String, selected: Boolean, choose: () -> Unit) {
    val bloom = LocalBloomColors.current
    Surface(
        onClick = choose, shape = CircleShape, color = if (selected) bloom.accent else bloom.pane,
        modifier = Modifier.height(44.dp),
    ) {
        Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (agent != null) BloomSprite(agent.name, agent.avatar, resolveBloomPhase(agent), size = 15.dp)
            Text(label, color = if (selected) bloom.on else bloom.ink,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ManageAgentsSheet(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    filteredAgentId: String? = null,
    onFilterAgent: (String?) -> Unit = {},
    onMessageAgent: (AgentInfo) -> Unit = {},
    onAddAgent: (name: String, model: String, avatar: String, color: String, effort: String?) -> Unit,
    onRemoveAgent: (String) -> Unit,
    onClearContext: (String) -> Unit,
    onCommand: (String, String) -> Unit,
    onRefresh: () -> Unit,
    onCancelTask: (String, String) -> Unit,
    onStopAll: () -> Unit,
    onInterruptAll: () -> Unit,
    onCancelWakeup: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val host = state.hostById(workspace.hostId)
    val models = remember(host, state.models, workspace.task) {
        if (workspace.task) host?.taskModels(state.models).orEmpty()
        else host?.availableModels(state.models) ?: state.models
    }
    val editable = state.connected && !workspace.isArchived
    var focusId by remember(workspace.id) { mutableStateOf(filteredAgentId) }
    val focused = workspace.agents.find { it.id == focusId }
    val shown = if (focused != null) listOf(focused) else workspace.agents
    var removal by remember { mutableStateOf<PendingRemoval?>(null) }
    removal?.let { RemovalConfirmation(it) { removal = null } }
    var configuring by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(workspace.agents.isEmpty() && editable) }
    var name by remember { mutableStateOf(state.presets.firstOrNull()?.name ?: "Helper") }
    var modelId by remember(models) { mutableStateOf(models.firstOrNull()?.id.orEmpty()) }
    var effort by remember(modelId) { mutableStateOf(models.firstOrNull { it.id == modelId }?.defaultEffort) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        if (workspace.agents.size > 1) {
            val tabs = rememberLazyListState()
            LaunchedEffect(focused?.id, workspace.agents.size) {
                tabs.animateScrollToItem(if (focused == null) 0 else workspace.agents.indexOf(focused) + 1)
            }
            LazyRow(state = tabs, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    AgentTab(null, "All · ${workspace.agents.size}", focused == null) {
                        focusId = null
                        onFilterAgent(null)
                    }
                }
                items(workspace.agents, key = { it.id }) { agent ->
                    AgentTab(agent, agent.name, agent == focused) {
                        focusId = agent.id
                        onFilterAgent(agent.id)
                    }
                }
            }
        }
        val body = rememberScrollState()
        LaunchedEffect(adding, focused?.id) { body.scrollTo(0) }
        Column(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(body).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!adding) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                if (shown.isEmpty()) Text("No agents in this session.", color = bloom.dim)
                shown.forEachIndexed { idx, ag ->
                    val shape = bloomSplicedShape(idx, shown.size, outer = 22.dp, inner = 5.dp)
                    Surface(shape = shape, color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                BloomSprite(
                                    agentName = ag.name,
                                    avatar = ag.avatar,
                                    phase = resolveBloomPhase(ag),
                                    size = 32.dp,
                                )
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = ag.name + if (ag.isDefault) " · default" else "",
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
                                if (editable) {
                                    IconButton(onClick = { onClearContext(ag.id) }, modifier = Modifier.size(36.dp)) {
                                        BloomArtIcon("refresh", size = 18.dp, tint = bloom.dim)
                                    }
                                    IconButton(onClick = {
                                        removal = PendingRemoval("Remove ${ag.name}?",
                                            "Remove this agent from ${workspace.name}? This cannot be undone.") {
                                            if (focused == ag) onFilterAgent(null)
                                            onRemoveAgent(ag.id)
                                        }
                                    }, modifier = Modifier.size(32.dp)) {
                                        BloomArtIcon("delete", size = 18.dp, tint = bloom.error)
                                    }
                                }
                            }

                            if (editable) {
                                val open = configuring == ag.id
                                BloomSelectPill(if (ag.fast) "Model · ⚡ fast" else "Model", open) {
                                    configuring = if (open) null else ag.id
                                }
                                if (open) {
                                    val choices = modelChoices(ag, models)
                                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        choices.forEach { model ->
                                            BloomSelectPill(model.label, model.id == ag.model) {
                                                if (model.id != ag.model) onCommand(ag.id, "/model ${model.id}")
                                            }
                                        }
                                    }
                                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        ag.effortLevels.forEach { level ->
                                            BloomSelectPill(level, level == ag.effort) {
                                                if (level != ag.effort) onCommand(ag.id, "/effort $level")
                                            }
                                        }
                                        BloomSelectPill("⚡ Fast", ag.fast) {
                                            onCommand(ag.id, if (ag.fast) "/fast off" else "/fast on")
                                        }
                                    }
                                }
                            }
                            if (!workspace.isArchived && (ag.backgroundTasks.isNotEmpty() || ag.wake != null)) {
                                val count = ag.backgroundTasks.size + if (ag.wake != null) 1 else 0
                                Text(if (ag.backgroundTasks.isEmpty()) "Scheduled" else "Background · $count",
                                    color = bloom.dim, fontSize = 12.sp)
                                ag.backgroundTasks.forEach { task ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(task.description.ifBlank { task.type }, color = bloom.dim,
                                            modifier = Modifier.weight(1f), fontSize = 13.sp)
                                        if (editable) BloomSelectPill("Stop", false) { onCancelTask(ag.id, task.id) }
                                    }
                                }
                                ag.wake?.let { wake ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(java.text.DateFormat.getTimeInstance().format(java.util.Date(wake.at)) +
                                            " · " + wake.reason, color = bloom.dim, modifier = Modifier.weight(1f))
                                        if (editable) BloomSelectPill("Cancel wake-up", false) { onCancelWakeup(ag.id) }
                                    }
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
                            label = { Text("Name") },
                            singleLine = true,
                            shape = RoundedCornerShape(16.dp),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            models.forEach { m ->
                                BloomSelectPill(m.label, modelId == m.id) { modelId = m.id }
                            }
                        }
                        val levels = models.find { it.id == modelId }?.effortLevels.orEmpty()
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            levels.forEach { level ->
                                BloomSelectPill(level, effort == level) { effort = level }
                            }
                        }
                        Button(
                            enabled = editable && name.isNotBlank() && models.any { it.id == modelId },
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                            onClick = {
                                val preset = state.presets.firstOrNull { it.name == name } ?: state.presets.firstOrNull()
                                onAddAgent(name.trim(), modelId, preset?.avatar ?: "✦", preset?.color ?: "#5050D9", effort)
                                adding = false
                            },
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                        ) { Text("Add to session") }
                    }
                }
            }
        }
        if (editable) {
            FlowRow(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BloomSelectPill(if (adding) "Cancel" else "Add agent", adding) { adding = !adding }
                val refreshing = workspace.hostId in state.refreshingModels
                BloomSelectPill(if (refreshing) "Refreshing…" else "Refresh models", false) {
                    if (!refreshing) onRefresh()
                }
                if (focused != null && !adding) {
                    BloomSelectPill("Message ${focused.name}", false) {
                        onMessageAgent(focused)
                        onDismiss()
                    }
                }
                if (workspace.agents.any { it.backgroundTasks.isNotEmpty() || it.wake != null }) {
                    BloomSelectPill("Stop everything", false, onStopAll)
                }
                if (workspace.isBusy) BloomSelectPill("Stop turns", false, onInterruptAll)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UpgradeConversationSheet(
    currentName: String,
    onUpgrade: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var projectName by remember(currentName) { mutableStateOf(currentName) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("升级为项目", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Text("将该独立对话升级为完整项目，自动拥有任务看板与多 Worker 协作。", style = MaterialTheme.typography.bodySmall, color = bloom.dim)
            Surface(shape = RoundedCornerShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (projectName.isEmpty()) Text("项目名称", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                    BasicTextField(
                        value = projectName,
                        onValueChange = { projectName = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                Surface(onClick = onDismiss, shape = CircleShape, color = bloom.pane, modifier = Modifier.weight(1f).height(46.dp)) {
                    Box(contentAlignment = Alignment.Center) { Text("取消", color = bloom.dim) }
                }
                Button(
                    enabled = projectName.isNotBlank(),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = { onUpgrade(projectName.trim()); onDismiss() },
                    modifier = Modifier.weight(1.3f).height(46.dp),
                ) { Text("升级为项目", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}
