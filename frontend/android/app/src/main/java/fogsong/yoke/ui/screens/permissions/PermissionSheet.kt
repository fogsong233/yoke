package fogsong.yoke.ui.screens.permissions

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AdminPanelSettings
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.*
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.ui.components.BloomSelectPill
import fogsong.yoke.ui.screens.chat.components.BloomSheetDragHandle
import fogsong.yoke.ui.theme.BloomShape
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date

private fun label(zh: String, en: String) = if (UiText.chinese) zh else en
private val permissionsTitle get() = label("Agent 权限", "Agent permissions")
private val pendingTitle get() = label("待审批", "Pending")
private val activeTitle get() = label("临时授权", "Active grants")
private val rulesTitle get() = label("权限策略", "Rules")

private fun AccessAction.title() = when (this) {
    AccessAction.VIEW -> label("观察屏幕", "View screen")
    AccessAction.INPUT -> label("操控屏幕", "Control screen")
    AccessAction.FILES -> label("搜索文件和查看目录", "Search files and list folders")
    AccessAction.TRANSFER -> label("收发文件", "Send and receive files")
    AccessAction.DISPATCH -> label("启动、停止或归档 Agent", "Start, stop or archive agents")
    AccessAction.MESSAGE -> label("Agent 互发消息", "Message other agents")
    AccessAction.HISTORY -> label("读取会话历史", "Read conversation history")
    AccessAction.PROJECT -> label("编辑项目看板", "Edit project boards")
}

private fun AccessMode.title() = when (this) {
    AccessMode.DEFAULT -> label("默认", "Default")
    AccessMode.ASK -> label("先问", "Ask")
    AccessMode.DENY -> label("禁止", "Deny")
}

private fun AccessPreset.title() = when (this) {
    AccessPreset.DEFAULT -> AccessMode.DEFAULT.title()
    AccessPreset.ASK_FIRST -> label("重要操作先问", "Ask first")
    AccessPreset.READ_ONLY -> label("只读", "Read only")
    AccessPreset.BLOCK_ALL -> label("全部禁止", "Block all")
}

private fun CenterUiState.deviceName(id: String) = hostById(id)?.label?.takeIf { it != id }?.let { "$it · $id" } ?: id

private fun AccessScope.title(state: CenterUiState) = listOfNotNull(
    projectId?.let { state.projectById(it)?.name ?: it },
    workspaceId?.let { state.workspaceById(it)?.name ?: it },
    agentId?.let { id -> state.workspaceById(workspaceId)?.agents?.find { it.id == id }?.name ?: id },
    hostId?.let { state.deviceName(it) } ?: label("所有目标设备", "All target devices"),
).joinToString("  /  ")

@Composable
internal fun PermissionEntryPoint(state: CenterUiState, open: () -> Unit, pendingOnly: Boolean = false) {
    val count = state.permissions?.pending?.size ?: 0
    if (pendingOnly && count == 0) return
    val bloom = LocalBloomColors.current
    Surface(
        onClick = open,
        color = if (count > 0) bloom.accent.copy(alpha = 0.1f) else bloom.pane,
        shape = BloomShape(14.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Row(
            Modifier.heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.AdminPanelSettings, null, tint = bloom.accent)
            Text(permissionsTitle, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = bloom.ink)
            if (count > 0) {
                Text("$count $pendingTitle", color = bloom.accent, fontWeight = FontWeight.Bold)
            }
            Icon(Icons.Rounded.ChevronRight, null, tint = bloom.dim)
        }
    }
}

private enum class Section { ACCESS, RULES }

@Composable
private fun Choice(title: String, current: String, options: List<String>, pick: (Int) -> Unit) {
    val bloom = LocalBloomColors.current
    var expanded by remember { mutableStateOf(false) }
    Box {
        Surface(onClick = { expanded = true }, shape = BloomShape(14.dp), color = bloom.pane) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(title, style = MaterialTheme.typography.labelMedium, color = bloom.dim)
                    Text(current, maxLines = 2, overflow = TextOverflow.Ellipsis, color = bloom.ink)
                }
                Icon(Icons.Rounded.ArrowDropDown, null, tint = bloom.accent)
            }
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }, modifier = Modifier.heightIn(max = 320.dp)) {
            options.forEachIndexed { i, name ->
                DropdownMenuItem(text = { Text(name) }, onClick = { expanded = false; pick(i) })
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RuleEditor(
    state: CenterUiState,
    snapshot: AgentPermissions,
    initial: AccessScope,
    client: CenterClient,
    back: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val original = remember { snapshot }
    var scope by remember { mutableStateOf(initial) }
    val existing = original.rules.find { it.scope == scope }
    var modes by remember(scope) { mutableStateOf(existing?.modes.orEmpty()) }
    val current = scope
    val projects = state.projects.filterNot { it.isArchived }
    val workspaces = state.workspaces.filterNot { it.isArchived }
    val agents = state.workspaceById(current.workspaceId)?.agents.orEmpty()
    val all = label("全部", "All")
    val stale = snapshot.revision != original.revision
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label("适用范围", "Scope"), Modifier.weight(1f), color = bloom.ink, fontWeight = FontWeight.Bold)
                TextButton(onClick = back) { Text(label("返回策略", "Back to rules")) }
            }
        }
        item {
            Choice(label("目标设备", "Target device"), current.hostId?.let { state.deviceName(it) } ?: all,
                listOf(all) + state.hosts.map { state.deviceName(it.id) }) { index ->
                scope = current.copy(hostId = state.hosts.getOrNull(index - 1)?.id)
            }
        }
        item {
            Choice(label("项目", "Project"), current.projectId?.let { state.projectById(it)?.name ?: it } ?: all,
                listOf(all) + projects.map { it.name + " · " + it.id }) { index ->
                scope = AccessScope(current.hostId, projectId = projects.getOrNull(index - 1)?.id)
            }
        }
        item {
            Choice(label("会话", "Conversation"), current.workspaceId?.let { state.workspaceById(it)?.name ?: it } ?: all,
                listOf(all) + workspaces.map { it.name + " · " + it.id }) { index ->
                scope = AccessScope(current.hostId, workspaceId = workspaces.getOrNull(index - 1)?.id)
            }
        }
        if (current.workspaceId != null) item {
            Choice("Agent", current.agentId?.let { id -> agents.find { it.id == id }?.name ?: id } ?: all,
                listOf(all) + agents.map { it.name + " · " + it.id }) { index ->
                scope = current.copy(agentId = agents.getOrNull(index - 1)?.id)
            }
        }
        item {
            Text(label("项目和会话任选其一。切换范围会载入该范围已有的策略。",
                "Choose a project or a conversation. Changing scope loads its saved rule."),
                style = MaterialTheme.typography.bodySmall, color = bloom.dim)
            Text(label("预设", "Presets"), Modifier.padding(vertical = 10.dp), color = bloom.ink, fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                AccessPreset.entries.forEach { preset ->
                    BloomSelectPill(preset.title(), modes == preset.modes()) { modes = preset.modes() }
                }
            }
            Text(label("屏幕观察和操控仍需用户委派。此处无法授予系统或 Shell 权限。",
                "Viewing and controlling a screen still require delegation. These rules cannot grant system or shell access."),
                Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.bodySmall, color = bloom.dim)
        }
        items(AccessAction.entries) { action ->
            Choice(action.title(), (modes[action] ?: AccessMode.DEFAULT).title(), AccessMode.entries.map { it.title() }) {
                val value = AccessMode.entries[it]
                modes = if (value == AccessMode.DEFAULT) modes - action else modes + (action to value)
            }
        }
        item {
            Text(current.title(state), style = MaterialTheme.typography.bodyMedium, color = bloom.ink)
            if (stale) Text(UiText.permissions_stale, color = bloom.error)
            Button(
                enabled = !stale && modes != existing?.modes.orEmpty(),
                modifier = Modifier.fillMaxWidth(),
                onClick = { if (client.setPermissionRule(original.revision, AccessRule(current, modes))) back() },
            ) {
                Text(if (modes.isEmpty()) label("删除此策略", "Remove rule") else label("保存策略", "Save rule"))
            }
            if (existing != null && modes.isNotEmpty()) TextButton(
                enabled = !stale, onClick = { modes = emptyMap() },
            ) { Text(label("恢复角色默认值", "Reset to role defaults"), color = bloom.error) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PermissionSheet(state: CenterUiState, client: CenterClient, dismiss: () -> Unit) {
    val bloom = LocalBloomColors.current
    var section by remember { mutableStateOf(Section.ACCESS) }
    val snapshot = state.permissions
    var edit by remember(state.initCount, state.connected) { mutableStateOf<AccessScope?>(null) }
    ModalBottomSheet(
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
        onDismissRequest = dismiss,
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(permissionsTitle, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, color = bloom.ink)
                IconButton(enabled = state.connected, onClick = { client.refreshPermissions() }) {
                    Icon(Icons.Rounded.Refresh, label("刷新权限", "Refresh permissions"), tint = bloom.accent)
                }
                TextButton(onClick = dismiss) { Text(label("关闭", "Close")) }
            }
            state.permissionsError?.let {
                Text(it, color = bloom.error, style = MaterialTheme.typography.bodyMedium)
            }
            if (snapshot == null || !state.connected) {
                Text(
                    when {
                        !state.connected -> UiText.disconnected
                        !state.permissionsSupported -> label("当前中心未提供权限管理。", "This Center does not support permission management.")
                        state.permissionsError != null -> label("请刷新后重试。", "Refresh and try again.")
                        else -> label("正在读取权限…", "Loading permissions…")
                    },
                    Modifier.padding(vertical = 22.dp), color = bloom.strong,
                )
                return@Column
            }
            val editing = edit
            if (editing != null) {
                RuleEditor(state, snapshot, editing, client) { edit = null }
                return@Column
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                BloomSelectPill(label("审批与授权", "Access") + " · " + snapshot.pending.size, section == Section.ACCESS) {
                    section = Section.ACCESS
                }
                BloomSelectPill(rulesTitle + " · " + snapshot.rules.size, section == Section.RULES) { section = Section.RULES }
            }
            Text(
                label(
                    "策略仅限制中心的 Agent 工具，不改变本机 Shell 或系统权限。禁止优先于先问，默认沿用角色权限。",
                    "Rules restrict Center tools only. Shell and system permissions stay unchanged. Deny overrides Ask. Default follows the role.",
                ),
                Modifier.padding(vertical = 12.dp), color = bloom.dim, style = MaterialTheme.typography.bodySmall,
            )
            if (section == Section.ACCESS) {
                AccessList(state, snapshot, client)
            } else {
                LazyColumn(contentPadding = PaddingValues(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        Button(onClick = { edit = AccessScope() }, modifier = Modifier.fillMaxWidth()) {
                            Text(label("新建策略", "New rule"))
                        }
                    }
                    if (snapshot.rules.isEmpty()) item {
                        Text(label("尚未设置限制。", "No additional restrictions."), color = bloom.dim)
                    }
                    items(snapshot.rules) { rule ->
                        Surface(onClick = { edit = rule.scope }, color = bloom.pane, shape = BloomShape(18.dp)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                Text(rule.scope.title(state), color = bloom.ink, fontWeight = FontWeight.SemiBold)
                                for ((mode, actions) in rule.modes.entries.groupBy({ it.value }, { it.key.title() })) {
                                    Text(mode.title() + " · " + actions.joinToString(", "), color = bloom.strong,
                                        style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AccessList(state: CenterUiState, snapshot: AgentPermissions, client: CenterClient) {
    val bloom = LocalBloomColors.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(snapshot) {
        do {
            now = System.currentTimeMillis()
            delay(1000)
        } while (snapshot.pending.any { it.expiresAt > now } || snapshot.active.any { it.expiresAt > now })
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (snapshot.pending.isNotEmpty() || snapshot.active.isNotEmpty()) item {
            TextButton(onClick = { client.revokePermission("all") }) {
                Text(label("拒绝全部请求并撤销临时授权", "Deny all requests and revoke grants"), color = bloom.error)
            }
        }
        for ((pending, entries) in listOf(true to snapshot.pending, false to snapshot.active)) {
            item {
                Text(if (pending) pendingTitle else activeTitle, style = MaterialTheme.typography.titleMedium, color = bloom.ink)
            }
            if (entries.isEmpty()) item {
                Text(if (pending) label("没有待审批请求", "No pending requests") else label("没有临时授权", "No temporary grants"),
                    color = bloom.dim)
            }
            items(entries, key = { "$pending/${it.id}" }) { entry ->
                val enabled = now < entry.expiresAt
                val time = DateFormat.getTimeInstance(DateFormat.MEDIUM).format(Date(entry.expiresAt))
                Surface(color = bloom.pane, shape = BloomShape(18.dp)) {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(entry.action.title(), style = MaterialTheme.typography.titleMedium, color = bloom.ink)
                        Text("${entry.agentName} · ${state.workspaceById(entry.workspaceId)?.name ?: entry.workspaceId}",
                            color = bloom.strong)
                        Text(state.deviceName(entry.hostId), color = bloom.dim, style = MaterialTheme.typography.bodySmall)
                        Text(entry.target, color = bloom.ink)
                        Text(if (enabled) label("$time 到期", "Expires at $time") else label("已过期", "Expired"),
                            color = bloom.dim, style = MaterialTheme.typography.labelMedium)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (pending) {
                                Button(enabled = enabled, onClick = { client.decidePermission(entry.id, AccessDecision.ONCE) }) {
                                    Text(label("允许一次", "Allow once"))
                                }
                                OutlinedButton(enabled = enabled, onClick = {
                                    client.decidePermission(entry.id, AccessDecision.QUARTER_HOUR)
                                }) { Text(label("允许 15 分钟", "Allow 15 min")) }
                                TextButton(enabled = enabled, onClick = {
                                    client.decidePermission(entry.id, AccessDecision.DENY)
                                }) { Text(label("拒绝", "Deny"), color = bloom.error) }
                            } else {
                                TextButton(onClick = { client.revokePermission(entry.id) }) {
                                    Text(label("撤销", "Revoke"), color = bloom.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
