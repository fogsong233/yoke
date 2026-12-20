package com.arteam.node.ui.components

import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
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
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.auth.AppearancePrefs
import com.arteam.node.data.auth.BloomTone
import com.arteam.node.data.auth.ThemeMode
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.HostInfo
import com.arteam.node.data.model.SearchHit
import com.arteam.node.ui.screens.chat.components.BloomSheetDragHandle
import com.arteam.node.ui.theme.BloomEase
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.bloomSplicedShape

@Composable
internal fun CenterLoginScreen(
    origin: String,
    checking: Boolean,
    error: String?,
    onLogin: (password: String, username: String?) -> Unit,
    onOpenSettings: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var showUsername by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bloom.bg)
            .systemBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            BloomMarkIcon(size = 58.dp, tint = bloom.accent)
            Text(
                text = "登录 Arteam",
                fontSize = 24.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.3).sp,
                color = bloom.ink,
            )
            Text(
                text = origin,
                style = MaterialTheme.typography.bodySmall,
                color = bloom.dim,
                fontFamily = FontFamily.Monospace,
            )
            Surface(
                shape = RoundedCornerShape(28.dp),
                color = bloom.pane,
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
                            shape = RoundedCornerShape(18.dp),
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
                        shape = RoundedCornerShape(18.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (!error.isNullOrBlank()) {
                        Text(error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                    }
                    Button(
                        onClick = { onLogin(password, username.takeIf { showUsername }) },
                        enabled = password.isNotEmpty() && !checking,
                        shape = CircleShape,
                        colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                        modifier = Modifier.fillMaxWidth().height(50.dp),
                    ) {
                        if (checking) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = bloom.on,
                            )
                            Spacer(Modifier.width(8.dp))
                        }
                        Text("登录并进入工作台", fontWeight = FontWeight.SemiBold)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        TextButton(onClick = { showUsername = !showUsername }) {
                            Text(if (showUsername) "仅密码登录" else "自托管账号密码", color = bloom.dim)
                        }
                        TextButton(onClick = onOpenSettings) {
                            Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.accent)
                            Spacer(Modifier.width(4.dp))
                            Text("本机设置", color = bloom.accent)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BloomSelectPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = if (selected) bloom.sel else bloom.pane,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) bloom.selink else bloom.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewChatDialog(
    state: CenterUiState,
    defaultProjectId: String?,
    onCreate: (name: String, hostId: String, model: String, projectId: String?, effort: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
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

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = if (defaultProjectId != null) "新建项目对话" else "新建独立对话",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
            )
            Surface(shape = RoundedCornerShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (name.isEmpty()) Text("对话标题（可选）", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                    BasicTextField(
                        value = name,
                        onValueChange = { name = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (onlineHosts.isNotEmpty()) {
                Text("执行设备", style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    onlineHosts.forEach { h ->
                        BloomSelectPill(label = h.label, selected = h.id == selectedHostId, onClick = { selectedHostId = h.id })
                    }
                }
            }
            if (models.isNotEmpty()) {
                Text("模型", style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    models.take(14).forEach { m ->
                        BloomSelectPill(label = m.label, selected = m.id == selectedModelId, onClick = { selectedModelId = m.id })
                    }
                }
            }
            val efforts = selectedModel?.effortLevels.orEmpty()
            if (efforts.isNotEmpty()) {
                Text("推理强度", style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    efforts.forEach { eff ->
                        BloomSelectPill(label = eff, selected = eff == selectedEffort, onClick = { selectedEffort = eff })
                    }
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Surface(
                    onClick = onDismiss,
                    shape = CircleShape,
                    color = bloom.pane,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text("取消", style = MaterialTheme.typography.labelLarge, color = bloom.dim)
                    }
                }
                Button(
                    enabled = selectedHostId.isNotBlank() && selectedModelId.isNotBlank(),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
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
                    modifier = Modifier.weight(1.4f).height(48.dp),
                ) { Text("创建对话", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewProjectDialog(
    state: CenterUiState,
    onListDirs: (prefix: String, hostId: String) -> Unit,
    onCreate: (name: String, path: String, hostId: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val onlineHosts = remember(state.hosts) { state.hosts.filter { it.connected } }
    var name by remember { mutableStateOf("") }
    var path by remember { mutableStateOf("") }
    var hostId by remember(onlineHosts) { mutableStateOf(onlineHosts.firstOrNull()?.id ?: "") }

    LaunchedEffect(path, hostId) {
        if (hostId.isNotBlank()) onListDirs(path, hostId)
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("新建项目", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Surface(shape = RoundedCornerShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (name.isEmpty()) Text("项目名称", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                    BasicTextField(
                        value = name,
                        onValueChange = { name = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (onlineHosts.isNotEmpty()) {
                Text("执行设备", style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    onlineHosts.forEach { h ->
                        BloomSelectPill(label = h.label, selected = h.id == hostId, onClick = { hostId = h.id })
                    }
                }
            }
            Surface(shape = RoundedCornerShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (path.isEmpty()) Text("目录路径（末级不存在可自动创建）", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                    BasicTextField(
                        value = path,
                        onValueChange = { path = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontFamily = FontFamily.Monospace),
                        cursorBrush = SolidColor(bloom.accent),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (state.dirHostId == hostId && state.dirSuggestions.isNotEmpty()) {
                Column(
                    modifier = Modifier.fillMaxWidth().heightIn(max = 170.dp).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    val dirs = state.dirSuggestions.take(10)
                    dirs.forEachIndexed { idx, dir ->
                        Surface(
                            onClick = {
                                path = dir
                                if (name.isBlank()) name = dir.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
                            },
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
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Surface(
                    onClick = onDismiss,
                    shape = CircleShape,
                    color = bloom.pane,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text("取消", style = MaterialTheme.typography.labelLarge, color = bloom.dim)
                    }
                }
                Button(
                    enabled = name.isNotBlank() && path.isNotBlank() && hostId.isNotBlank(),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = {
                        onCreate(name.trim(), path.trim(), hostId)
                        onDismiss()
                    },
                    modifier = Modifier.weight(1.4f).height(48.dp),
                ) { Text("创建项目", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SearchMessagesSheet(
    state: CenterUiState,
    onSearch: (String) -> Unit,
    onSelectHit: (SearchHit) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    var query by remember { mutableStateOf(state.searchQuery) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("搜索消息", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Surface(
                    shape = RoundedCornerShape(28.dp),
                    color = bloom.pane,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Rounded.Search, contentDescription = null, tint = bloom.dim, modifier = Modifier.size(19.dp))
                        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (query.isEmpty()) Text("输入关键词…", style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
                            BasicTextField(
                                value = query,
                                onValueChange = { query = it },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                                cursorBrush = SolidColor(bloom.accent),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
                Button(
                    enabled = query.isNotBlank(),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = { onSearch(query.trim()) },
                    modifier = Modifier.height(48.dp),
                ) { Text("搜索") }
            }
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                if (state.searchResults.isEmpty() && state.searchQuery.isNotBlank()) {
                    item {
                        Text(
                            "没有找到匹配「${state.searchQuery}」的消息",
                            color = bloom.dim,
                            modifier = Modifier.padding(vertical = 20.dp, horizontal = 6.dp),
                        )
                    }
                }
                itemsIndexed(state.searchResults, key = { _, it -> "${it.workspaceId}_${it.messageId}" }) { idx, hit ->
                    val shape = bloomSplicedShape(idx, state.searchResults.size, outer = 22.dp, inner = 5.dp)
                    Surface(
                        onClick = { onSelectHit(hit); onDismiss() },
                        shape = shape,
                        color = bloom.pane,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier.size(36.dp).clip(CircleShape).background(bloom.sel),
                                contentAlignment = Alignment.Center,
                            ) {
                                BloomArtIcon("conversation", size = 18.dp, tint = bloom.selink)
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(hit.workspaceName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(hit.snippet, style = MaterialTheme.typography.bodySmall, color = bloom.dim, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Exact Web Bloom `LookSheet` + `Controls.tsx` (`BloomOptions`):
 * Opened directly from the Drawer's Clover brand mark — 4 scalloped tone badges + reset,
 * Light / Dark / System mode buttons with `Art.tsx#light_mode` & `Art.tsx#dark_mode` + reset,
 * plus shortcut into unified native Settings!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BloomLookSheet(
    prefs: AppearancePrefs,
    onUpdatePrefs: ((AppearancePrefs) -> AppearancePrefs) -> Unit,
    onOpenFullAppearanceSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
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
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                BloomArtIcon("palette", size = 24.dp)
                Text("Bloom 外观", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink, modifier = Modifier.weight(1f))
                Surface(onClick = { onDismiss(); onOpenFullAppearanceSettings() }, shape = CircleShape, color = bloom.pane) {
                    Text("更多设置", style = MaterialTheme.typography.labelMedium, color = bloom.accent, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                }
            }

            Surface(shape = RoundedCornerShape(24.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        BloomTone.entries.forEach { tone ->
                            val selected = prefs.tone == tone && !prefs.dynamicColor
                            val sc by animateFloatAsState(if (selected) 1.08f else 0.92f, tween(300, easing = BloomEase), label = "lk_sc")
                            val rot by animateFloatAsState(if (selected) 15f else 0f, tween(340, easing = BloomEase), label = "lk_rot")
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .graphicsLayer { scaleX = sc; scaleY = sc }
                                    .clickable { onUpdatePrefs { it.copy(tone = tone, dynamicColor = false) } },
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(if (selected) 42.dp else 36.dp)
                                        .rotate(rot)
                                        .clip(if (selected) BloomScallopedBadgeShape else CircleShape)
                                        .background(Color(tone.swatchHex)),
                                )
                                if (selected) {
                                    BloomArtIcon("check", size = 18.dp, tint = Color.White)
                                }
                            }
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(prefs.tone.label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = bloom.dim)
                        Surface(
                            onClick = { onUpdatePrefs { it.copy(tone = BloomTone.IRIS, dynamicColor = false) } },
                            shape = CircleShape,
                            color = bloom.soft,
                            modifier = Modifier.size(34.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                BloomArtIcon("refresh", size = 16.dp, tint = bloom.dim)
                            }
                        }
                    }
                }
            }

            Surface(shape = RoundedCornerShape(24.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("Mode", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = bloom.ink, modifier = Modifier.weight(1f))
                    Surface(
                        onClick = { onUpdatePrefs { it.copy(themeMode = ThemeMode.SYSTEM) } },
                        shape = CircleShape,
                        color = if (prefs.themeMode == ThemeMode.SYSTEM) bloom.sel else bloom.soft,
                        modifier = Modifier.size(38.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            BloomArtIcon("refresh", size = 17.dp, tint = if (prefs.themeMode == ThemeMode.SYSTEM) bloom.selink else bloom.dim)
                        }
                    }
                    Surface(
                        onClick = { onUpdatePrefs { it.copy(themeMode = ThemeMode.LIGHT) } },
                        shape = CircleShape,
                        color = if (prefs.themeMode == ThemeMode.LIGHT) bloom.sel else bloom.soft,
                        modifier = Modifier.size(42.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            BloomArtIcon("light_mode", size = 20.dp)
                        }
                    }
                    Surface(
                        onClick = { onUpdatePrefs { it.copy(themeMode = ThemeMode.DARK) } },
                        shape = CircleShape,
                        color = if (prefs.themeMode == ThemeMode.DARK) bloom.sel else bloom.soft,
                        modifier = Modifier.size(42.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            BloomArtIcon("dark_mode", size = 20.dp, tint = if (prefs.themeMode == ThemeMode.DARK) bloom.selink else bloom.accent)
                        }
                    }
                }
            }
        }
    }
}
