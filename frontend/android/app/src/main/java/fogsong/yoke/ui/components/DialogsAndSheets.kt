package fogsong.yoke.ui.components

import fogsong.yoke.core.UiText
import fogsong.yoke.data.auth.PanelPasswords
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import fogsong.yoke.data.model.taskModels
import fogsong.yoke.data.model.taskHosts
import fogsong.yoke.data.model.parentFolder
import fogsong.yoke.data.model.workspaceHosts
import fogsong.yoke.data.model.FolderStart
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Lock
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
import fogsong.yoke.data.auth.AppearancePrefs
import fogsong.yoke.data.auth.BloomTone
import fogsong.yoke.data.auth.ThemeMode
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.ui.screens.chat.components.BloomSheetDragHandle
import fogsong.yoke.ui.theme.BloomEase
import fogsong.yoke.ui.theme.LocalBloomColors
import fogsong.yoke.ui.theme.bloomSplicedShape

@Composable
internal fun CenterLoginScreen(
    passwords: PanelPasswords,
    checking: Boolean,
    error: String?,
    onLogin: (password: String, username: String?, rememberPassword: Boolean) -> Unit,
    onOpenSettings: () -> Unit,
) = androidx.compose.runtime.key(passwords) {
    val bloom = LocalBloomColors.current
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var showUsername by remember { mutableStateOf(false) }
    var rememberPassword by remember { mutableStateOf(true) }
    var saved by remember { mutableStateOf<PanelPasswords.Login?>(null) }
    var loaded by remember { mutableStateOf(false) }
    LaunchedEffect(passwords) {
        val login = withContext(Dispatchers.IO) { passwords.read() }
        saved = login
        username = login?.username.orEmpty()
        showUsername = login?.username != null
        rememberPassword = passwords.enabled
        loaded = true
    }
    val account = username.trim().takeIf { showUsername }
    // Keep the stored secret out of editable text, selection, IME and saved instance state.
    val stored = saved?.takeIf { it.username == account && password.isEmpty() }
    val editable = loaded && !checking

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
                text = UiText.sign_in_to_yoke,
                fontSize = 24.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.3).sp,
                color = bloom.ink,
            )
            Text(
                text = passwords.origin,
                style = MaterialTheme.typography.bodySmall,
                color = bloom.dim,
                fontFamily = FontFamily.Monospace,
            )
            Surface(
                shape = BloomShape(28.dp),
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
                            enabled = editable,
                            onValueChange = { username = it },
                            label = { Text(UiText.username_self_hosted) },
                            singleLine = true,
                            shape = BloomShape(18.dp),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    OutlinedTextField(
                        value = password,
                        enabled = editable,
                        onValueChange = { password = it },
                        label = { Text(if (stored != null) UiText.saved_panel_password else if (showUsername) UiText.password else UiText.panel_password) },
                        leadingIcon = { Icon(Icons.Rounded.Lock, contentDescription = null) },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        singleLine = true,
                        shape = BloomShape(18.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.weight(1f).clip(BloomShape(14.dp))
                                .toggleable(rememberPassword, enabled = editable) { enabled ->
                                    rememberPassword = enabled
                                    if (!enabled) {
                                        passwords.forget()
                                        saved = null
                                    }
                                }.padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Checkbox(checked = rememberPassword, onCheckedChange = null, enabled = editable,
                                colors = CheckboxDefaults.colors(checkedColor = bloom.accent, checkmarkColor = bloom.on))
                            Text(UiText.remember_panel_password, color = bloom.ink, fontSize = 14.sp)
                        }
                        if (saved != null) {
                            TextButton(enabled = editable, onClick = {
                                passwords.forget()
                                saved = null
                                rememberPassword = false
                            }) { Text(UiText.forget_panel_password, color = bloom.dim) }
                        }
                    }
                    if (!error.isNullOrBlank()) {
                        Text(error, style = MaterialTheme.typography.bodySmall, color = bloom.error)
                    }
                    Button(
                        onClick = { onLogin(stored?.password ?: password, account, rememberPassword) },
                        enabled = editable && (stored != null || password.isNotEmpty()) && account?.isBlank() != true,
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
                        Text(UiText.sign_in_and_open_workspace, fontWeight = FontWeight.SemiBold)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        TextButton(enabled = editable, onClick = { showUsername = !showUsername; password = "" }) {
                            Text(if (showUsername) UiText.password_only else UiText.self_hosted_account, color = bloom.dim)
                        }
                        TextButton(onClick = onOpenSettings) {
                            Icon(Icons.Rounded.Settings, contentDescription = null, modifier = Modifier.size(16.dp), tint = bloom.accent)
                            Spacer(Modifier.width(4.dp))
                            Text(UiText.local_settings, color = bloom.accent)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun BloomSelectPill(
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
    onListDirs: (String, String) -> Unit,
    onCreateInFolder: (name: String, path: String, hostId: String) -> Boolean,
    onCreate: (name: String, hostId: String, model: String, projectId: String?, effort: String?) -> Boolean,
    onRefresh: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val onlineHosts = if (defaultProjectId == null) state.workspaceHosts(null) else state.taskHosts(defaultProjectId)
    val project = state.projects.find { it.id == defaultProjectId }
    val preferred = project?.hostId ?: state.workspaces.find { it.id == project?.leadWorkspaceId }?.hostId
    var name by remember { mutableStateOf("") }
    var selectedHostId by remember { mutableStateOf(preferred ?: onlineHosts.singleOrNull()?.id.orEmpty()) }
    LaunchedEffect(onlineHosts.map { it.id }) {
        if (selectedHostId.isEmpty()) selectedHostId = onlineHosts.singleOrNull()?.id.orEmpty()
    }
    var directory by remember(selectedHostId) { mutableStateOf("") }
    val withFolder = defaultProjectId == null && directory.isNotBlank()
    val selectedHost: HostInfo? = onlineHosts.firstOrNull { it.id == selectedHostId }
    val models = remember(selectedHost, state.models) {
        selectedHost?.taskModels(state.models).orEmpty()
    }
    val context = androidx.compose.ui.platform.LocalContext.current
    val prefs = remember { context.getSharedPreferences("conversation-model", 0) }
    val drafts = remember { mutableMapOf<String, Pair<String, String?>>() }
    val key = "${state.centerOrigin}/$selectedHostId"
    val choice = remember(key) {
        drafts[key] ?: if (defaultProjectId == null) {
            prefs.getString("$key/model", "").orEmpty() to prefs.getString("$key/effort", null)
        } else "" to null
    }
    var selectedModelId by remember(key) { mutableStateOf(choice.first) }
    val selectedModel = models.firstOrNull { it.id == selectedModelId }
    var selectedEffort by remember(key, selectedModelId) {
        mutableStateOf(choice.second?.takeIf { choice.first == selectedModelId })
    }
    androidx.compose.runtime.SideEffect { drafts[key] = selectedModelId to selectedEffort }

    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth().bloomSheetScroll()
                .padding(horizontal = 18.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = if (defaultProjectId != null) UiText.new_worker else UiText.new_conversation,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
            )
            Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (name.isEmpty()) Text(UiText.title_optional, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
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
                Text(UiText.device, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    onlineHosts.forEach { h ->
                        BloomSelectPill(label = h.label, selected = h.id == selectedHostId, onClick = { selectedHostId = h.id })
                    }
                }
            }
            if (defaultProjectId == null && selectedHost != null) {
                ChatFolder(state, selectedHostId, directory, state.connected, optional = selectedHost.taskChat, onListDirs) { directory = it }
            }
            when {
                !state.connected -> Text(UiText.disconnected, color = bloom.error)
                onlineHosts.isEmpty() -> Text(UiText.no_online_device_supports_temporary_conversations, color = bloom.error)
                selectedHost == null -> Text(UiText.select_a_device, color = bloom.dim)
                withFolder || !selectedHost.taskChat -> Unit
                else -> {
                    val refreshing = selectedHostId in state.refreshingModels
                    BloomSelectPill(if (refreshing) UiText.refreshing else UiText.refresh_models, false) {
                        if (!refreshing) onRefresh(selectedHostId)
                    }
                    if (models.isEmpty()) Text(UiText.no_compatible_model_available, color = bloom.error)
                }
            }
            if (!withFolder && models.isNotEmpty()) {
                Text(UiText.model, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    models.forEach { m ->
                        BloomSelectPill(label = m.label, selected = m.id == selectedModelId, onClick = { selectedModelId = m.id })
                    }
                }
            }
            val efforts = selectedModel?.effortLevels.orEmpty()
            if (!withFolder && efforts.isNotEmpty()) {
                Text(UiText.reasoning_effort, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BloomSelectPill(UiText.model_default, selectedEffort == null) { selectedEffort = null }
                    efforts.forEach { eff ->
                        BloomSelectPill(label = UiText.state(eff), selected = eff == selectedEffort, onClick = { selectedEffort = eff })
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
                        Text(UiText.cancel, style = MaterialTheme.typography.labelLarge, color = bloom.dim)
                    }
                }
                Button(
                    enabled = state.connected && selectedHost != null && (withFolder || selectedModel != null),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = {
                        val title = name.trim().ifEmpty { if (project == null) UiText.temporary_conversation else UiText.worker }
                        if (withFolder) {
                            if (onCreateInFolder(title, directory.trim(), selectedHostId)) onDismiss()
                        } else if (onCreate(
                            title,
                            selectedHostId,
                            selectedModelId,
                            defaultProjectId,
                            selectedEffort?.takeIf { it in efforts },
                        )) {
                            if (defaultProjectId == null) {
                                prefs.edit().putString("$key/model", selectedModelId)
                                    .putString("$key/effort", selectedEffort?.takeIf { it in efforts }).apply()
                            }
                            onDismiss()
                        }
                    },
                    modifier = Modifier.weight(1.4f).height(48.dp),
                ) { Text(UiText.start, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
private fun ChatFolder(
    state: CenterUiState,
    hostId: String,
    path: String,
    online: Boolean,
    optional: Boolean,
    onListDirs: (String, String) -> Unit,
    onPath: (String) -> Unit,
) {
    val bloom = LocalBloomColors.current
    LaunchedEffect(path, hostId, online) {
        if (online && path.isNotBlank()) {
            kotlinx.coroutines.delay(120)
            onListDirs(path, hostId)
        }
    }

    Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
        Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
            if (path.isEmpty()) Text(if (optional) UiText.folder_path_optional else UiText.folder_path, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
            BasicTextField(
                value = path,
                onValueChange = onPath,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink, fontFamily = FontFamily.Monospace),
                cursorBrush = SolidColor(bloom.accent),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    if (!online) Text(UiText.select_an_online_device, color = bloom.error)
    val parent = parentFolder(path)
    if (parent != path) BloomSelectPill("↑ $parent", false) { onPath(parent) }
    if (online && (state.dirHostId == null || state.dirHostId == hostId) &&
        state.dirPrefix == path && state.dirSuggestions.isNotEmpty()) {
        Column(
            modifier = Modifier.fillMaxWidth().heightIn(max = 170.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            val dirs = state.dirSuggestions
            dirs.forEachIndexed { idx, dir ->
                Surface(
                    onClick = { onPath(dir) },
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

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewProjectDialog(
    state: CenterUiState,
    folder: FolderStart?,
    onListDirs: (prefix: String, hostId: String) -> Unit,
    onCreate: (name: String, path: String, hostId: String, projectName: String?, projectId: String?) -> Boolean,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val targetProjectId = folder?.projectId
    val projectFolders = targetProjectId?.let { state.projectById(it) }?.allFolders.orEmpty()
    val onlineHosts = remember(state.hosts, state.projects, state.workspaces, targetProjectId) {
        state.workspaceHosts(targetProjectId)
    }
    var name by remember(folder) { mutableStateOf("") }
    var path by remember(folder) { mutableStateOf(folder?.path ?: "~/") }
    var projectName by remember(folder) { mutableStateOf("") }
    var hostId by remember(folder) {
        val preferred = folder?.hostId
        mutableStateOf(
            when {
                preferred != null && onlineHosts.any { it.id == preferred } -> preferred
                preferred != null && targetProjectId != null -> preferred
                else -> onlineHosts.firstOrNull()?.id.orEmpty()
            },
        )
    }

    val online = state.connected && onlineHosts.any { it.id == hostId }
    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth().bloomSheetScroll()
                .padding(horizontal = 18.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = when {
                    folder == null -> UiText.new_project
                    !folder.projectName.isNullOrBlank() -> "${UiText.new_conversation} · ${folder.projectName}"
                    else -> UiText.new_conversation
                },
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = bloom.ink,
            )
            Surface(shape = BloomShape(18.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp)) {
                    if (name.isEmpty()) Text(if (folder == null) UiText.project_name else UiText.workspace_name_optional, style = MaterialTheme.typography.bodyLarge, color = bloom.mute)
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
                Text(UiText.device, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    onlineHosts.forEach { h ->
                        BloomSelectPill(label = h.label, selected = h.id == hostId, onClick = { if (hostId != h.id) path = "~/"; hostId = h.id })
                    }
                }
            }
            if (projectFolders.size > 1) {
                Text(UiText.project_folders, style = MaterialTheme.typography.labelLarge, color = bloom.accent)
                projectFolders.forEach { root ->
                    val device = onlineHosts.find { it.id == root.hostId } ?: return@forEach
                    BloomSelectPill("${device.label} · ${root.path}", hostId == root.hostId && path == root.path) {
                        hostId = root.hostId
                        path = root.path
                    }
                }
            }
            ChatFolder(state, hostId, path, online, optional = false, onListDirs) { path = it }
            val normalized = path.trim().replace('\\', '/').trimEnd('/')
            fun contains(host: String, path: String): Boolean {
                val root = path.replace('\\', '/').trimEnd('/')
                return root.isNotEmpty() && host == hostId && (normalized == root || normalized.startsWith("$root/"))
            }
            val newProject = folder != null && targetProjectId == null && normalized !in listOf("", "~") &&
                state.projects.none { contains(it.hostId ?: "local", it.root) } &&
                state.workspaces.none { it.projectLink != null && contains(it.hostId, it.cwd) }
            if (newProject) {
                Surface(shape = BloomShape(18.dp), color = bloom.pane) {
                    Box(Modifier.fillMaxWidth().padding(14.dp)) {
                        if (projectName.isEmpty()) Text(UiText.new_project_name_optional, color = bloom.mute)
                        BasicTextField(projectName, { projectName = it }, singleLine = true,
                            textStyle = MaterialTheme.typography.bodyLarge.copy(color = bloom.ink),
                            modifier = Modifier.fillMaxWidth())
                    }
                }
            }
            if (online && state.dirHostId == hostId && state.dirPrefix == path) {
                if (state.dirLoading) Text(UiText.loading_folders, color = bloom.dim)
                state.dirError?.let { error ->
                    Text(error, color = bloom.error)
                    BloomSelectPill(UiText.retry, false) { onListDirs(path, hostId) }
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
                        Text(UiText.cancel, style = MaterialTheme.typography.labelLarge, color = bloom.dim)
                    }
                }
                Button(
                    enabled = online && (folder != null || name.isNotBlank()) && path.isNotBlank(),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = bloom.accent, contentColor = bloom.on),
                    onClick = {
                        val title = name.trim().ifBlank { normalized.substringAfterLast('/').ifBlank { "workspace" } }
                        if (onCreate(title, path.trim(), hostId, projectName.trim().takeIf { newProject }, targetProjectId)) onDismiss()
                    },
                    modifier = Modifier.weight(1.4f).height(48.dp),
                ) { Text(if (folder == null) UiText.create_project else UiText.start, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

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
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss,
        containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().bloomSheetScroll().padding(horizontal = 18.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                BloomArtIcon("palette", size = 24.dp)
                Text(UiText.bloom_appearance, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = bloom.ink, modifier = Modifier.weight(1f))
                Surface(onClick = { onDismiss(); onOpenFullAppearanceSettings() }, shape = CircleShape, color = bloom.pane) {
                    Text(UiText.more_settings, style = MaterialTheme.typography.labelMedium, color = bloom.accent, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BloomSelectPill("Google Sans Flex", prefs.webFont) { onUpdatePrefs { it.copy(webFont = true) } }
                BloomSelectPill(UiText.system_font, !prefs.webFont) { onUpdatePrefs { it.copy(webFont = false) } }
            }
            Surface(shape = BloomShape(24.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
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

            Surface(shape = BloomShape(24.dp), color = bloom.pane, modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(UiText.mode, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = bloom.ink, modifier = Modifier.weight(1f))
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
