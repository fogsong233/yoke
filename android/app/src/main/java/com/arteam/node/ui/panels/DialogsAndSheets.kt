package com.arteam.node.ui.panels

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arteam.node.client.CenterUiState
import com.arteam.node.client.HostInfo
import com.arteam.node.client.SearchHit
import com.arteam.node.ui.motion.BloomAgentOrb
import com.arteam.node.ui.theme.SettingsIconBadge

@Composable
internal fun CenterLoginScreen(
    origin: String,
    checking: Boolean,
    error: String?,
    onLogin: (password: String, username: String?) -> Unit,
    onOpenSettings: () -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var showUsername by remember { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                BloomAgentOrb(
                    avatar = "✦",
                    accentColor = MaterialTheme.colorScheme.primary,
                    runState = if (checking) com.arteam.node.client.RunState.WORKING else com.arteam.node.client.RunState.IDLE,
                    size = 64.dp,
                )
                Text("登录 Arteam Center", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Text(
                    text = origin,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontFamily = FontFamily.Monospace,
                )
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        if (showUsername) {
                            OutlinedTextField(
                                value = username,
                                onValueChange = { username = it },
                                label = { Text("用户名（自托管模式）") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text(if (showUsername) "密码" else "Panel 访问密码") },
                            leadingIcon = { Icon(Icons.Rounded.Lock, contentDescription = null) },
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        if (!error.isNullOrBlank()) {
                            Text(error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        }
                        Button(
                            onClick = { onLogin(password, username.takeIf { showUsername }) },
                            enabled = password.isNotEmpty() && !checking,
                            modifier = Modifier.fillMaxWidth().height(50.dp),
                        ) {
                            if (checking) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(18.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                )
                                Spacer(Modifier.width(8.dp))
                            }
                            Text("登录并进入工作台")
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            TextButton(onClick = { showUsername = !showUsername }) {
                                Text(if (showUsername) "仅密码登录" else "自托管账号密码")
                            }
                            TextButton(onClick = onOpenSettings) {
                                Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("本机设置")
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
internal fun NewChatDialog(
    state: CenterUiState,
    defaultProjectId: String?,
    onCreate: (name: String, hostId: String, model: String, projectId: String?, effort: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val onlineHosts = remember(state.hosts) { state.hosts.filter { it.connected } }
    var name by remember { mutableStateOf("") }
    var selectedHostId by remember(onlineHosts) { mutableStateOf(onlineHosts.firstOrNull()?.id ?: "") }
    val selectedHost: HostInfo? = onlineHosts.firstOrNull { it.id == selectedHostId }
    val models = remember(selectedHost, state.models) {
        selectedHost?.availableModels(state.models) ?: state.models
    }
    var selectedModelId by remember(models) { mutableStateOf(models.firstOrNull()?.id ?: "") }
    val selectedModel = models.firstOrNull { it.id == selectedModelId }
    var selectedEffort by remember(selectedModel) { mutableStateOf(selectedModel?.defaultEffort ?: selectedModel?.effort) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (defaultProjectId != null) "新建项目对话" else "新建独立对话") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("对话标题（可选）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (onlineHosts.isNotEmpty()) {
                    Text("执行设备", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        onlineHosts.forEach { h ->
                            FilterChip(
                                selected = h.id == selectedHostId,
                                onClick = { selectedHostId = h.id },
                                label = { Text(h.label) },
                            )
                        }
                    }
                }
                if (models.isNotEmpty()) {
                    Text("模型", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        models.take(12).forEach { m ->
                            FilterChip(
                                selected = m.id == selectedModelId,
                                onClick = { selectedModelId = m.id },
                                label = { Text(m.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            )
                        }
                    }
                }
                val efforts = selectedModel?.effortLevels.orEmpty()
                if (efforts.isNotEmpty()) {
                    Text("推理强度", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        efforts.forEach { eff ->
                            FilterChip(
                                selected = eff == selectedEffort,
                                onClick = { selectedEffort = eff },
                                label = { Text(eff) },
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = selectedHostId.isNotBlank() && selectedModelId.isNotBlank(),
                onClick = {
                    onCreate(
                        name.trim().ifEmpty { "新对话" },
                        selectedHostId,
                        selectedModelId,
                        defaultProjectId,
                        selectedEffort,
                    )
                    onDismiss()
                },
            ) { Text("创建") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NewProjectDialog(
    state: CenterUiState,
    onListDirs: (prefix: String, hostId: String) -> Unit,
    onCreate: (name: String, path: String, hostId: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val onlineHosts = remember(state.hosts) { state.hosts.filter { it.connected } }
    var name by remember { mutableStateOf("") }
    var path by remember { mutableStateOf("") }
    var hostId by remember(onlineHosts) { mutableStateOf(onlineHosts.firstOrNull()?.id ?: "") }

    LaunchedEffect(path, hostId) {
        if (hostId.isNotBlank()) onListDirs(path, hostId)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("新建项目") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("项目名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (onlineHosts.isNotEmpty()) {
                    Text("设备", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        onlineHosts.forEach { h ->
                            FilterChip(
                                selected = h.id == hostId,
                                onClick = { hostId = h.id },
                                label = { Text(h.label) },
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = path,
                    onValueChange = { path = it },
                    label = { Text("目录路径") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (state.dirHostId == hostId && state.dirSuggestions.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 160.dp)
                            .verticalScroll(rememberScrollState()),
                    ) {
                        state.dirSuggestions.take(10).forEach { dir ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        path = dir
                                        if (name.isBlank()) name = dir.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
                                    }
                                    .padding(vertical = 8.dp, horizontal = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.Rounded.Folder, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                                Spacer(Modifier.width(8.dp))
                                Text(dir, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = name.isNotBlank() && path.isNotBlank() && hostId.isNotBlank(),
                onClick = {
                    onCreate(name.trim(), path.trim(), hostId)
                    onDismiss()
                },
            ) { Text("创建") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SearchMessagesSheet(
    state: CenterUiState,
    onSearch: (String) -> Unit,
    onSelectHit: (SearchHit) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf(state.searchQuery) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("搜索消息", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("输入关键词…") },
                    leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    enabled = query.isNotBlank(),
                    onClick = { onSearch(query.trim()) },
                ) { Text("搜索") }
            }
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp),
            ) {
                if (state.searchResults.isEmpty() && state.searchQuery.isNotBlank()) {
                    item {
                        Text(
                            "没有找到匹配「${state.searchQuery}」的消息",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(vertical = 20.dp),
                        )
                    }
                }
                items(state.searchResults, key = { "${it.workspaceId}_${it.messageId}" }) { hit ->
                    ListItem(
                        modifier = Modifier.clickable {
                            onSelectHit(hit)
                            onDismiss()
                        },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        leadingContent = { SettingsIconBadge(Icons.Rounded.Hub) },
                        headlineContent = { Text(hit.workspaceName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        supportingContent = { Text(hit.snippet, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    )
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                }
            }
        }
    }
}
