package fogsong.yoke.ui.screens.chat.components

import fogsong.yoke.core.UiText
import fogsong.yoke.ui.components.bloomSheetScroll
import fogsong.yoke.ui.screens.chat.livePhase
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.clickable
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import fogsong.yoke.data.model.ModelOption
import fogsong.yoke.ui.components.PendingRemoval
import fogsong.yoke.ui.components.RemovalConfirmation
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import fogsong.yoke.ui.components.BloomSelectPill
import fogsong.yoke.data.model.taskModels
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.data.model.parentFolder
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.bloomSplicedShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fogsong.yoke.data.model.AgentInfo
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.ChatMessage
import fogsong.yoke.data.model.WorkspaceInfo
import fogsong.yoke.ui.components.BloomArtIcon
import fogsong.yoke.ui.components.BloomModelMeter
import fogsong.yoke.ui.components.BloomSprite
import fogsong.yoke.ui.components.BloomPhase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.bloomSplicedShape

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
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().bloomSheetScroll().padding(horizontal = 16.dp).padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                BloomSheetActionRow(
                    shape = bloomSplicedShape(0, 2, outer = 22.dp, inner = 5.dp),
                    iconName = "checklist",
                    label = UiText.copy_markdown_source,
                    onClick = { onCopy(); onDismiss() },
                )
                BloomSheetActionRow(
                    shape = bloomSplicedShape(1, 2, outer = 22.dp, inner = 5.dp),
                    iconName = "reply",
                    label = UiText.quote_and_reply,
                    onClick = { onQuote(); onDismiss() },
                )
            }
            if (targets.isNotEmpty()) {
                Text(
                    text = UiText.forward_to_another_agent,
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
    shape: androidx.compose.ui.graphics.Shape,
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
    val current = models.find { it.id == agent.model }
    val backend = agent.backend ?: current?.backend ?: when {
        agent.model.startsWith("gpt-") -> "codex"
        agent.model.substringBefore('/') in setOf("agy", "cursor", "qoder") -> agent.model.substringBefore('/')
        else -> "claude"
    }
    return models.filter { it.backend == backend && (backend != "acp" || it.harness == current?.harness) }
}

internal fun contextAmount(value: Long): String = when {
    value >= 1_000_000 -> String.format(java.util.Locale.ROOT, "%.1fM", value / 1_000_000.0)
    value >= 1000 -> "${value / 1000}k"
    else -> value.toString()
}

@Composable
private fun AgentChoice(label: String, choices: List<Pair<String, String>>, selected: String,
    onSelect: (String) -> Unit) {
    val bloom = LocalBloomColors.current
    var expanded by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.widthIn(max = 210.dp).height(44.dp).clip(BloomShape(18.dp)).background(bloom.soft)
            .clickable(enabled = choices.isNotEmpty()) { expanded = true }
            .padding(start = 10.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = bloom.strong,
                modifier = Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (choices.isNotEmpty()) BloomArtIcon("expand_more", size = 16.dp, tint = bloom.mute)
        }
        DropdownMenu(expanded, { expanded = false }, shape = BloomShape(20.dp), containerColor = bloom.pane) {
            choices.forEach { (id, title) ->
                DropdownMenuItem(text = { Text(title, color = if (id == selected) bloom.strong else bloom.ink) },
                    onClick = { expanded = false; if (id != selected) onSelect(id) })
            }
        }
    }
}

@Composable
private fun AgentTab(agent: AgentInfo?, label: String, selected: Boolean, phase: BloomPhase = BloomPhase.IDLE, choose: () -> Unit) {
    val bloom = LocalBloomColors.current
    Surface(
        onClick = choose, shape = CircleShape, color = if (selected) bloom.accent else bloom.pane,
        modifier = Modifier.height(44.dp),
    ) {
        Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (agent != null) BloomSprite(agent.name, agent.avatar, phase, size = 15.dp)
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
    var adding by remember { mutableStateOf(workspace.agents.isEmpty() && editable) }
    var name by remember { mutableStateOf(state.presets.firstOrNull()?.name ?: "Helper") }
    var modelId by remember(models) { mutableStateOf(models.firstOrNull()?.id.orEmpty()) }
    var effort by remember(modelId) { mutableStateOf(models.firstOrNull { it.id == modelId }?.defaultEffort) }

    BloomSessionSheet(onDismiss) { close ->
        Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 14.dp, bottom = 9.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(UiText.session_activity, Modifier.weight(1f), color = bloom.ink, fontSize = 18.sp,
                fontWeight = FontWeight.Bold, letterSpacing = (-0.4).sp)
            IconButton(onClick = close, modifier = Modifier.size(44.dp)) {
                BloomArtIcon("close", size = 24.dp, tint = bloom.ink)
            }
        }
        if (workspace.agents.size > 1) {
            val tabs = rememberLazyListState()
            LaunchedEffect(focused?.id, workspace.agents.size) {
                tabs.animateScrollToItem(if (focused == null) 0 else workspace.agents.indexOf(focused) + 1)
            }
            LazyRow(state = tabs, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    AgentTab(null, UiText.all(workspace.agents.size), focused == null) {
                        focusId = null
                        onFilterAgent(null)
                    }
                }
                items(workspace.agents, key = { it.id }) { agent ->
                    AgentTab(agent, agent.name, agent == focused, workspace.livePhase(agent)) {
                        focusId = agent.id
                        onFilterAgent(agent.id)
                    }
                }
            }
        }
        val body = rememberScrollState()
        LaunchedEffect(adding, focused?.id) { body.scrollTo(0) }
        Column(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).bloomSheetScroll(body).padding(horizontal = 13.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!adding) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                if (shown.isEmpty()) Text(UiText.no_agents_in_this_session, color = bloom.dim)
                shown.forEachIndexed { idx, ag ->
                    val shape = bloomSplicedShape(idx, shown.size, outer = 22.dp, inner = 5.dp)
                    Surface(shape = shape, color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                BloomSprite(ag.name, ag.avatar, workspace.livePhase(ag), size = 32.dp)
                                Text(ag.name, modifier = Modifier.weight(1f).padding(start = 10.dp),
                                    fontSize = 16.sp, fontWeight = FontWeight.Bold, color = bloom.ink,
                                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                                if (editable) {
                                    IconButton(onClick = { onClearContext(ag.id) }, modifier = Modifier.size(44.dp)) {
                                        BloomArtIcon("refresh", size = 22.dp, tint = bloom.dim)
                                    }
                                    IconButton(onClick = {
                                        removal = PendingRemoval(UiText.remove(ag.name),
                                            UiText.remove_this_agent_from_this_cannot_be(workspace.name)) {
                                            if (focused == ag) onFilterAgent(null)
                                            onRemoveAgent(ag.id)
                                        }
                                    }, modifier = Modifier.size(44.dp)) {
                                        BloomArtIcon("close", size = 21.dp, tint = bloom.dim)
                                    }
                                }
                            }
                            val choices = modelChoices(ag, models)
                            val current = choices.find { it.id == ag.model }
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp),
                                verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                AgentChoice(current?.label ?: ag.model.substringAfterLast('/'),
                                    if (editable) choices.map { it.id to it.label } else emptyList(), ag.model) {
                                    onCommand(ag.id, "/model $it")
                                }
                                val levels = ag.effortLevels.ifEmpty { current?.effortLevels.orEmpty() }
                                if (levels.isNotEmpty() || ag.effort != null) {
                                    AgentChoice(UiText.state(ag.effort ?: current?.defaultEffort ?: UiText.auto_label),
                                        if (editable) levels.map { it to UiText.state(it) } else emptyList(), ag.effort.orEmpty()) {
                                        onCommand(ag.id, "/effort $it")
                                    }
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                ag.context?.let { usage ->
                                    Text(contextAmount(usage.tokens) + " / " + contextAmount(usage.window),
                                        color = bloom.dim, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    BloomModelMeter(null, usage.tokens, usage.window)
                                }
                                if (editable || ag.fast) {
                                    Text(UiText.fast, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                        color = if (ag.fast) bloom.strong else bloom.dim,
                                        modifier = Modifier.clip(BloomShape(12.dp)).clickable(enabled = editable) {
                                            onCommand(ag.id, if (ag.fast) "/fast off" else "/fast on")
                                        }.padding(horizontal = 8.dp, vertical = 6.dp))
                                }
                            }
                            if (!workspace.isArchived && (ag.backgroundTasks.isNotEmpty() || ag.wake != null)) {
                                val count = ag.backgroundTasks.size + if (ag.wake != null) 1 else 0
                                Text(if (ag.backgroundTasks.isEmpty()) UiText.scheduled else UiText.background_label(count),
                                    color = bloom.dim, fontSize = 12.sp)
                                ag.backgroundTasks.forEach { task ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(task.description.ifBlank { task.type }, color = bloom.dim,
                                            modifier = Modifier.weight(1f), fontSize = 13.sp)
                                        if (editable) BloomSelectPill(UiText.stop, false) { onCancelTask(ag.id, task.id) }
                                    }
                                }
                                ag.wake?.let { wake ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(java.text.DateFormat.getTimeInstance().format(java.util.Date(wake.at)) +
                                            " · " + wake.reason, color = bloom.dim, modifier = Modifier.weight(1f))
                                        if (editable) BloomSelectPill(UiText.cancel_wake_up, false) { onCancelWakeup(ag.id) }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AnimatedVisibility(visible = adding) {
                Surface(shape = BloomShape(22.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text(UiText.name) },
                            singleLine = true,
                            shape = BloomShape(16.dp),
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
                        ) { Text(UiText.add_to_session) }
                    }
                }
            }
        }
        if (editable) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 16.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.weight(1f).height(48.dp).clip(BloomShape(24.dp)).background(bloom.accent)
                    .clickable { adding = !adding }, horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically) {
                    BloomArtIcon(if (adding) "close" else "add", size = 23.dp, tint = bloom.on)
                    Text(if (adding) UiText.cancel else UiText.add_agent, color = bloom.on,
                        fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                val refreshing = workspace.hostId in state.refreshingModels
                Text(if (refreshing) UiText.refreshing else UiText.refresh_models,
                    Modifier.clip(BloomShape(18.dp)).clickable(enabled = !refreshing) { onRefresh() }
                        .padding(horizontal = 6.dp, vertical = 12.dp),
                    fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = bloom.dim)
            }
            FlowRow(Modifier.fillMaxWidth().padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (focused != null && !adding) {
                    BloomSelectPill(UiText.message_label(focused.name), false) {
                        onMessageAgent(focused)
                        close()
                    }
                }
                if (workspace.agents.any { it.backgroundTasks.isNotEmpty() || it.wake != null }) {
                    BloomSelectPill(UiText.stop_everything, false, onStopAll)
                }
                if (workspace.isBusy) BloomSelectPill(UiText.stop_turns, false, onInterruptAll)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UpgradeConversationSheet(
    currentName: String,
    state: CenterUiState,
    hostId: String,
    onListDirs: (prefix: String, hostId: String) -> Unit,
    onUpgrade: (String, String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var projectName by remember(currentName) { mutableStateOf(currentName) }
    var folderPath by remember(currentName) { mutableStateOf("") }
    val hostOnline = state.connected && state.hosts.any { it.id == hostId && it.connected }
    LaunchedEffect(folderPath, hostId, hostOnline) {
        if (hostOnline && folderPath.isNotBlank()) {
            kotlinx.coroutines.delay(120)
            onListDirs(folderPath, hostId)
        }
    }
    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().bloomSheetScroll().padding(horizontal = 18.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(UiText.upgrade_to_project, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Text(
                if (folderPath.isNotBlank()) UiText.bind_folder_hint else UiText.upgrade_folder_hint,
                style = MaterialTheme.typography.bodySmall,
                color = bloom.dim,
            )
            Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (projectName.isEmpty()) Text(UiText.project_name, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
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
            Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (folderPath.isEmpty()) Text(UiText.folder_path_optional, style = MaterialTheme.typography.bodyMedium, color = bloom.mute)
                    BasicTextField(
                        value = folderPath,
                        onValueChange = { folderPath = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontFamily = FontFamily.Monospace),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (folderPath.isNotBlank()) {
                val parent = parentFolder(folderPath)
                if (parent != folderPath) BloomSelectPill("↑ $parent", false) { folderPath = parent }
                if (hostOnline && state.dirHostId == hostId && state.dirPrefix == folderPath) {
                    if (state.dirLoading) Text(UiText.loading_folders, style = MaterialTheme.typography.bodySmall, color = bloom.dim)
                    state.dirError?.let { error ->
                        Text(error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                        BloomSelectPill(UiText.retry, false) { onListDirs(folderPath, hostId) }
                    }
                }
                if (hostOnline && (state.dirHostId == null || state.dirHostId == hostId) &&
                    state.dirPrefix == folderPath && state.dirSuggestions.isNotEmpty()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().heightIn(max = 160.dp).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        val dirs = state.dirSuggestions
                        dirs.forEachIndexed { idx, dir ->
                            Surface(
                                onClick = { folderPath = dir },
                                shape = bloomSplicedShape(idx, dirs.size, outer = 18.dp, inner = 5.dp),
                                color = bloom.pane,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Icon(Icons.Rounded.Folder, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.accent)
                                    Text(dir, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                Surface(onClick = onDismiss, shape = CircleShape, color = bloom.pane, modifier = Modifier.weight(1f).height(46.dp)) {
                    Box(contentAlignment = Alignment.Center) { Text(UiText.cancel, color = bloom.dim) }
                }
                Button(
                    enabled = projectName.isNotBlank() && (folderPath.isBlank() || hostOnline),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = {
                        onUpgrade(projectName.trim(), folderPath.trim().takeIf { it.isNotEmpty() })
                        onDismiss()
                    },
                    modifier = Modifier.weight(1.3f).height(46.dp),
                ) { Text(UiText.upgrade_to_project, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}
