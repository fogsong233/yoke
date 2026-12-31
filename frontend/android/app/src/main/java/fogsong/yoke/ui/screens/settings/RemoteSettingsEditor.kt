package fogsong.yoke.ui.screens.settings

import fogsong.yoke.core.UiText
import fogsong.yoke.ui.SelectionBottomSheet
import fogsong.yoke.ui.SheetOption
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import fogsong.yoke.ui.theme.BloomShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Save
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import fogsong.yoke.logic.CenterClient
import fogsong.yoke.data.model.CenterUiState
import fogsong.yoke.data.model.HostInfo
import fogsong.yoke.data.model.ModelOption
import fogsong.yoke.data.model.RemoteSettingsSnapshot
import fogsong.yoke.ui.theme.LocalSemanticColors
import fogsong.yoke.ui.theme.SettingsDivider
import fogsong.yoke.ui.theme.SettingsGroupCard
import fogsong.yoke.ui.theme.SettingsNavRow
import fogsong.yoke.ui.theme.SettingsSectionHeader
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal val SHARE_ID_REGEX = Regex("^[A-Za-z0-9_-]{1,64}$")
internal val CREDENTIAL_NAME_REGEX = Regex("^[\\w-]+$")
internal val HARNESS_PROXY_KEYS = listOf("default", "claude", "codex", "cursor", "agy", "qoder")

internal enum class RemoteSettingsTab(private val display: () -> String) {
    GENERAL({ UiText.settings_tab_general }),
    NODE({ UiText.settings_tab_node }),
    ACCOUNTS({ UiText.settings_tab_accounts }),
    PROVIDERS({ UiText.settings_tab_providers }),
    BROWSER({ UiText.settings_tab_browser }),
    LOGIN({ UiText.settings_tab_login });

    val label get() = display()
}

internal fun defaultSettingsHostId(
    managedCenter: Boolean,
    hosts: List<HostInfo>,
    initialHostId: String?,
): String? {
    val online = hosts.filter { it.connected }
    if (initialHostId != null) {
        return if (!managedCenter || online.any { it.id == initialHostId }) {
            initialHostId
        } else {
            online.firstOrNull()?.id
        }
    }
    return if (managedCenter) online.firstOrNull()?.id else null
}

internal fun visibleRemoteSettingsTabs(
    selectedHostId: String?,
    selectedHost: HostInfo?,
    managedCenter: Boolean,
): List<RemoteSettingsTab> = when {
    selectedHostId == null -> if (managedCenter) emptyList() else listOf(RemoteSettingsTab.GENERAL, RemoteSettingsTab.LOGIN)
    selectedHost?.codexOnly == true -> listOf(RemoteSettingsTab.GENERAL)
    else -> listOf(
        RemoteSettingsTab.GENERAL,
        RemoteSettingsTab.NODE,
        RemoteSettingsTab.ACCOUNTS,
        RemoteSettingsTab.PROVIDERS,
        RemoteSettingsTab.BROWSER,
    )
}

internal fun modelSelectionOptions(
    models: List<ModelOption>,
    currentModelId: String,
): List<SheetOption<String?>> {
    val result = ArrayList<SheetOption<String?>>(models.size + 2)
    result.add(SheetOption(null, UiText.system_default, null))
    if (currentModelId.isNotEmpty() && models.none { it.id == currentModelId }) {
        result.add(SheetOption(currentModelId, currentModelId, null))
    }
    for (m in models) {
        result.add(SheetOption(m.id, m.label, m.id.takeIf { it != m.label }))
    }
    return result
}

internal fun effortSelectionOptions(
    selectedModel: ModelOption?,
    currentEffort: String,
): List<SheetOption<String?>> {
    val levels = (selectedModel?.effortLevels.orEmpty() + listOfNotNull(currentEffort.takeIf { it.isNotEmpty() })).distinct()
    return listOf(SheetOption<String?>(null, UiText.model_default, null)) +
        levels.map { SheetOption(it, UiText.state(it), null) }
}

internal fun isValidShareDraft(
    id: String,
    path: String,
    existingIds: Set<String>,
): Boolean {
    val cleanId = id.trim()
    val cleanPath = path.trim()
    return SHARE_ID_REGEX.matches(cleanId) && cleanId !in existingIds && cleanPath.isNotEmpty()
}

/**
 * Updates a pending edit map for GET/PATCH /api/settings.
 * Configured secret fields arrive from the server as Boolean (`true`), so clearing
 * an input back to blank (`value == null`) must remove the pending edit instead of
 * emitting `null` (which would silently wipe secrets or fail validation with HTTP 400).
 */
internal fun applyRemoteSettingEdit(
    map: MutableMap<String, Any?>,
    key: String,
    value: Any?,
    orig: Any?,
) {
    if (value == orig || (value == null && (orig == null || orig is Boolean))) {
        map.remove(key)
    } else {
        map[key] = value
    }
}

/**
 * Explicit Clear / Undo helper for clearable fields (including masked secrets arriving as `true`).
 */
internal fun setRemoteSettingExplicitClear(
    map: MutableMap<String, Any?>,
    key: String,
    clear: Boolean,
    orig: Any?,
) {
    if (!clear) {
        map.remove(key)
    } else if (orig != null) {
        map[key] = null
    } else {
        map.remove(key)
    }
}

internal fun buildRemoteSettingsChanges(
    edits: Map<String, Map<String, Any?>>,
    deletions: Map<String, Boolean>,
    additions: Map<String, String>,
): JSONArray {
    val arr = JSONArray()
    val touchedKeys = (edits.keys + deletions.keys + additions.keys).toSet()
    for (k in touchedKeys) {
        val parts = k.split('\u0000', limit = 2)
        val section = parts[0]
        val name = parts.getOrNull(1)?.takeIf { it.isNotEmpty() }
        if (deletions[k] == true) {
            arr.put(
                JSONObject().put("section", section).apply {
                    if (name != null) put("name", name)
                    put("values", JSONObject.NULL)
                },
            )
            continue
        }
        val pending = edits[k].orEmpty()
        if (pending.isNotEmpty() || additions.containsKey(k)) {
            val values = JSONObject()
            for ((fk, fv) in pending) values.put(fk, fv ?: JSONObject.NULL)
            arr.put(
                JSONObject().put("section", section).apply {
                    if (name != null) put("name", name)
                    put("values", values)
                },
            )
        }
    }
    return arr
}

/**
 * Full native Material 3 editor for Center and remote node settings (GET/PATCH /api/settings),
 * mirroring frontend/webview/src/workspace/SettingsDialog.tsx with optimistic dirty tracking.
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteSettingsEditor(
    centerClient: CenterClient,
    centerState: CenterUiState,
    initialHostId: String?,
) {
    val scope = rememberCoroutineScope()
    val semantic = LocalSemanticColors.current
    val onlineHosts = remember(centerState.hosts) { centerState.hosts.filter { it.connected } }
    var selectedHostId by remember {
        mutableStateOf(defaultSettingsHostId(centerState.managedCenter, centerState.hosts, initialHostId))
    }
    var selectedTab by remember { mutableStateOf(RemoteSettingsTab.GENERAL) }
    var pendingTargetHostId by remember { mutableStateOf<String?>(null) }
    var showSwitchConfirm by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf<String?>(null) }
    var snapshot by remember { mutableStateOf<RemoteSettingsSnapshot?>(null) }
    var loading by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var savedBanner by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableIntStateOf(0) }

    // Pending field changes keyed by "section\u0000name" -> mutable map of key -> value (null clears)
    val edits = remember(selectedHostId, reloadTick) { mutableStateMapOf<String, MutableMap<String, Any?>>() }
    val deletions = remember(selectedHostId, reloadTick) { mutableStateMapOf<String, Boolean>() }
    val additions = remember(selectedHostId, reloadTick) { mutableStateMapOf<String, String>() }
    val proxyUrlDraftKeys = remember(selectedHostId, reloadTick) { mutableStateMapOf<String, Boolean>() }
    val dirty = edits.values.any { it.isNotEmpty() } || deletions.values.any { it } || additions.isNotEmpty()

    var newProvider by remember(selectedHostId, reloadTick) { mutableStateOf("") }
    var newAccount by remember(selectedHostId, reloadTick) { mutableStateOf("") }
    var newShareId by remember(selectedHostId, reloadTick) { mutableStateOf("") }
    var newShareLabel by remember(selectedHostId, reloadTick) { mutableStateOf("") }
    var newSharePath by remember(selectedHostId, reloadTick) { mutableStateOf("") }

    val selectedHost: HostInfo? = selectedHostId?.let { centerState.hostById(it) }
    val targetOffline = selectedHostId != null && selectedHost?.connected != true
    val tabs = remember(selectedHostId, selectedHost, centerState.managedCenter) {
        visibleRemoteSettingsTabs(selectedHostId, selectedHost, centerState.managedCenter)
    }
    val activeTab = if (selectedTab in tabs) selectedTab else tabs.firstOrNull()

    LaunchedEffect(centerState.managedCenter, onlineHosts.map { it.id }) {
        if (centerState.managedCenter && selectedHostId == null && onlineHosts.isNotEmpty()) {
            selectedHostId = onlineHosts.first().id
            selectedTab = RemoteSettingsTab.GENERAL
        }
    }

    LaunchedEffect(selectedHostId, reloadTick, centerState.managedCenter) {
        if (centerState.managedCenter && selectedHostId == null) {
            snapshot = null
            error = null
            savedBanner = null
            loading = false
            return@LaunchedEffect
        }
        loading = true
        error = null
        savedBanner = null
        centerClient.fetchRemoteSettings(selectedHostId)
            .onSuccess { snapshot = it }
            .onFailure {
                snapshot = null
                error = it.message ?: UiText.cannot_read_settings
            }
        loading = false
    }

    fun groupKey(section: String, name: String? = null) = "$section\u0000${name.orEmpty()}"

    fun clearPending() {
        edits.clear()
        deletions.clear()
        additions.clear()
        proxyUrlDraftKeys.clear()
        newProvider = ""
        newAccount = ""
        newShareId = ""
        newShareLabel = ""
        newSharePath = ""
    }

    fun switchTarget(nextHostId: String?) {
        clearPending()
        savedBanner = null
        error = null
        snapshot = null
        selectedTab = RemoteSettingsTab.GENERAL
        selectedHostId = nextHostId
    }

    fun requestSwitchTarget(nextHostId: String?) {
        if (nextHostId == selectedHostId) return
        if (dirty) {
            pendingTargetHostId = nextHostId
            showSwitchConfirm = true
        } else {
            switchTarget(nextHostId)
        }
    }

    fun origValue(section: String, key: String, name: String? = null): Any? =
        snapshot?.group(section, name)?.values?.get(key)

    fun currentString(section: String, key: String, name: String? = null): String {
        val k = groupKey(section, name)
        val pending = edits[k]
        if (pending != null && pending.containsKey(key)) {
            return when (val v = pending[key]) {
                null, is Boolean -> ""
                else -> v.toString()
            }
        }
        val orig = origValue(section, key, name)
        return when (orig) {
            null, is Boolean -> ""
            else -> orig.toString()
        }
    }

    fun currentBool(section: String, key: String, default: Boolean = false, name: String? = null): Boolean {
        val k = groupKey(section, name)
        val pending = edits[k]
        if (pending != null && pending.containsKey(key)) {
            return (pending[key] as? Boolean) ?: default
        }
        return (origValue(section, key, name) as? Boolean) ?: default
    }

    fun isConfiguredMasked(section: String, key: String, name: String? = null): Boolean =
        origValue(section, key, name) == true

    fun isClearing(section: String, key: String, name: String? = null): Boolean {
        val k = groupKey(section, name)
        val pending = edits[k] ?: return false
        return pending.containsKey(key) && pending[key] == null && origValue(section, key, name) != null
    }

    fun putEdit(section: String, key: String, value: Any?, name: String? = null) {
        val k = groupKey(section, name)
        val map = edits.getOrPut(k) { LinkedHashMap() }
        applyRemoteSettingEdit(map, key, value, origValue(section, key, name))
        edits[k] = LinkedHashMap(map)
        savedBanner = null
    }

    fun setExplicitClear(section: String, key: String, clear: Boolean, name: String? = null) {
        val k = groupKey(section, name)
        val map = edits.getOrPut(k) { LinkedHashMap() }
        setRemoteSettingExplicitClear(map, key, clear, origValue(section, key, name))
        edits[k] = LinkedHashMap(map)
        savedBanner = null
    }

    fun buildChanges(): JSONArray = buildRemoteSettingsChanges(edits, deletions, additions)

    fun save() {
        val snap = snapshot ?: return
        if (targetOffline || saving) return
        val changes = buildChanges()
        if (changes.length() == 0) return
        scope.launch {
            saving = true
            error = null
            centerClient.patchRemoteSettings(selectedHostId, snap.version, changes)
                .onSuccess {
                    snapshot = it
                    clearPending()
                    savedBanner = UiText.saved
                }
                .onFailure { error = it.message ?: UiText.could_not_save_refresh_and_retry }
            saving = false
        }
    }

    // Target selector chips
    val showTargetSelector = (!centerState.managedCenter && onlineHosts.isNotEmpty()) ||
        (centerState.managedCenter && onlineHosts.isNotEmpty())
    if (showTargetSelector) {
        SettingsSectionHeader(UiText.configuration_target)
        FlowRow(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (!centerState.managedCenter) {
                FilterChip(
                    selected = selectedHostId == null,
                    enabled = !saving,
                    onClick = { requestSwitchTarget(null) },
                    label = { Text("Center") },
                )
            }
            onlineHosts.forEach { host ->
                FilterChip(
                    selected = selectedHostId == host.id,
                    enabled = !saving,
                    onClick = { requestSwitchTarget(host.id) },
                    label = { Text(host.label) },
                )
            }
            if (selectedHostId != null && onlineHosts.none { it.id == selectedHostId }) {
                FilterChip(
                    selected = true,
                    enabled = false,
                    onClick = {},
                    label = { Text((selectedHost?.label ?: selectedHostId.orEmpty()) + UiText.offline_label) },
                )
            }
        }
    }

    // Empty state on managed Cloudflare Center with no online nodes
    if (centerState.managedCenter && selectedHostId == null) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            shape = BloomShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    UiText.managed_center_no_online_nodes,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = {
                    if (!centerState.connected) centerClient.retryConnect()
                    reloadTick++
                }) {
                    Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(UiText.refresh)
                }
            }
        }
        return
    }

    if (targetOffline) {
        Text(
            UiText.target_node_offline,
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
        )
    }

    // Category tabs matching Web Settings
    if (tabs.size > 1) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            tabs.forEach { tab ->
                FilterChip(
                    selected = activeTab == tab,
                    enabled = !saving,
                    onClick = { selectedTab = tab },
                    label = { Text(tab.label) },
                )
            }
        }
    }

    if (loading) {
        LinearProgressIndicator(modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp))
    }
    error?.let {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            TextButton(onClick = { reloadTick++ }) { Text(UiText.retry) }
        }
    }
    savedBanner?.let {
        Text(it, color = semantic.success, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
    }

    val snap = snapshot ?: return
    if (selectedHostId == null && snap.version == "managed") {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            shape = BloomShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Text(
                UiText.managed_center_hint,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(16.dp),
            )
        }
        return
    }

    @Composable
    fun settingField(
        section: String,
        key: String,
        label: String,
        name: String? = null,
        isSecret: Boolean = false,
        canClear: Boolean = false,
        placeholder: String = "",
        keyboardType: KeyboardType = KeyboardType.Text,
        onValueTransform: ((String) -> Any?)? = null,
    ) {
        val masked = isSecret || isConfiguredMasked(section, key, name)
        val configured = isConfiguredMasked(section, key, name)
        val clearing = isClearing(section, key, name)
        val value = currentString(section, key, name)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = if (clearing) "" else value,
                enabled = !saving && !clearing && !targetOffline,
                onValueChange = { raw ->
                    val nextValue = if (onValueTransform != null) {
                        onValueTransform(raw)
                    } else {
                        raw.ifBlank { null }
                    }
                    putEdit(section, key, nextValue, name)
                },
                label = { Text(label) },
                placeholder = {
                    Text(
                        when {
                            clearing -> UiText.settings_will_be_cleared
                            configured -> UiText.configured_leave_blank_to_keep_label
                            else -> placeholder
                        },
                    )
                },
                visualTransformation = if (masked) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (masked) KeyboardType.Password else keyboardType,
                    autoCorrectEnabled = false,
                ),
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            if (configured && canClear) {
                TextButton(
                    enabled = !saving && !targetOffline,
                    onClick = { setExplicitClear(section, key, clear = !clearing, name = name) },
                ) {
                    Text(if (clearing) UiText.settings_undo else UiText.settings_clear_value)
                }
            }
        }
    }

    @Composable
    fun removableGroupHeader(
        section: String,
        title: String,
        onToggled: ((Boolean) -> Unit)? = null,
    ): Boolean {
        val k = groupKey(section)
        val exists = snap.group(section) != null
        val deleted = deletions[k] == true
        val active = (exists || additions.containsKey(k)) && !deleted
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Switch(
                checked = active,
                enabled = !saving && !targetOffline,
                onCheckedChange = { enable ->
                    if (enable) {
                        deletions.remove(k)
                        if (!exists) additions[k] = ""
                    } else {
                        additions.remove(k)
                        edits.remove(k)
                        if (exists) deletions[k] = true
                    }
                    savedBanner = null
                    onToggled?.invoke(enable)
                },
            )
        }
        return active
    }

    // --- Center-scoped tabs ---
    if (selectedHostId == null) {
        when (activeTab) {
            RemoteSettingsTab.GENERAL -> {
                SettingsSectionHeader(UiText.workspaces_and_storage)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        settingField(
                            section = "workspace",
                            key = "archive_after_days",
                            label = UiText.auto_archive_after_days_0_disables,
                            keyboardType = KeyboardType.Number,
                            onValueTransform = { raw -> raw.filter { it.isDigit() }.toIntOrNull() },
                        )
                    }
                }

                SettingsSectionHeader(UiText.server_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        settingField(
                            section = "server",
                            key = "remote_uploads_url",
                            label = UiText.remote_uploads_url_optional,
                            canClear = true,
                            keyboardType = KeyboardType.Uri,
                        )
                        settingField(
                            section = "server",
                            key = "host",
                            label = UiText.server_host,
                            placeholder = "0.0.0.0",
                        )
                        settingField(
                            section = "server",
                            key = "port",
                            label = UiText.server_port,
                            placeholder = "9800",
                            keyboardType = KeyboardType.Number,
                            onValueTransform = { raw -> raw.filter { it.isDigit() }.toIntOrNull() },
                        )
                        settingField(
                            section = "server",
                            key = "web_dir",
                            label = UiText.server_web_dir,
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(UiText.server_debug, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                            Switch(
                                checked = currentBool("server", "debug", default = false),
                                enabled = !saving && !targetOffline,
                                onCheckedChange = { putEdit("server", "debug", it) },
                            )
                        }
                    }
                }

                SettingsSectionHeader(UiText.rtc_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (removableGroupHeader("rtc", UiText.manage_rtc_config)) {
                            settingField("rtc", "stun", UiText.rtc_stun, placeholder = "stun:stun.cloudflare.com:3478")
                            settingField("rtc", "turn_urls", UiText.rtc_turn_urls, canClear = true, placeholder = "turns:...")
                            settingField("rtc", "turn_key_id", UiText.rtc_turn_key_id)
                            settingField("rtc", "turn_key_api_token", UiText.rtc_turn_key_api_token, isSecret = true, canClear = true)
                            settingField("rtc", "turn_secret", UiText.rtc_turn_secret, isSecret = true, canClear = true)
                        }
                    }
                }
            }

            RemoteSettingsTab.LOGIN -> {
                val authExists = snap.group("auth") != null
                SettingsSectionHeader(UiText.login_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(
                            if (authExists) UiText.login_enabled_hint else UiText.login_disabled_hint,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        settingField("auth", "username", UiText.login_username)
                        settingField("auth", "password", UiText.login_password, isSecret = true)
                        settingField(
                            section = "auth",
                            key = "max_age_days",
                            label = UiText.login_max_age_days,
                            placeholder = "30",
                            keyboardType = KeyboardType.Number,
                            onValueTransform = { raw -> raw.filter { it.isDigit() }.toIntOrNull() },
                        )
                    }
                }
            }

            else -> Unit
        }
    } else {
        // --- Node-scoped tabs ---
        val models = remember(selectedHost, centerState.models) {
            selectedHost?.availableModels(centerState.models) ?: centerState.models
        }
        val selectedModelId = currentString("projects", "model")
        val selectedModel = models.firstOrNull { it.id == selectedModelId }
        val selectedEffort = currentString("projects", "effort")
        val modelOptions = remember(models, selectedModelId) { modelSelectionOptions(models, selectedModelId) }
        val effortOptions = remember(selectedModel, selectedEffort) { effortSelectionOptions(selectedModel, selectedEffort) }

        when (activeTab) {
            RemoteSettingsTab.GENERAL -> {
                SettingsSectionHeader(UiText.default_project_model)
                SettingsGroupCard {
                    Column(Modifier.padding(vertical = 4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                UiText.defaults_for_projects_hint,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(
                                enabled = !targetOffline && selectedHostId !in centerState.refreshingModels,
                                onClick = { centerClient.refreshModels(selectedHostId) },
                            ) {
                                Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(if (selectedHostId in centerState.refreshingModels) UiText.refreshing else UiText.refresh_models)
                            }
                        }
                        SettingsDivider()
                        SettingsNavRow(
                            icon = Icons.Rounded.Memory,
                            title = UiText.default_model,
                            summary = when {
                                selectedModelId.isEmpty() -> UiText.system_default
                                selectedModel != null -> selectedModel.label
                                else -> selectedModelId
                            },
                            enabled = !saving && !targetOffline,
                            onClick = { picker = "model" },
                        )
                        if (effortOptions.size > 1) {
                            SettingsDivider()
                            SettingsNavRow(
                                icon = Icons.Rounded.Psychology,
                                title = UiText.reasoning_effort_label,
                                summary = if (selectedEffort.isEmpty()) UiText.model_default else UiText.state(selectedEffort),
                                enabled = !saving && !targetOffline,
                                onClick = { picker = "effort" },
                            )
                        }
                    }
                }
            }

            RemoteSettingsTab.NODE -> {
                snapshot?.let { current -> current.harnesses?.let { harnesses ->
                    key(selectedHostId) {
                        HarnessSettingsEditor(
                            settings = harnesses,
                            version = current.version,
                            busy = saving || loading,
                            editingBlocked = targetOffline || dirty,
                            onRefresh = {
                                val target = selectedHostId
                                scope.launch {
                                    centerClient.fetchRemoteSettings(target).onSuccess { if (target == selectedHostId) snapshot = it }
                                }
                            },
                            onEdit = { edit, saved ->
                                val payload = runCatching { edit.payload(current.version) }.getOrNull()
                                if (payload == null) {
                                    error = UiText.harness_invalid_fields
                                } else {
                                    val target = selectedHostId
                                    scope.launch {
                                        saving = true
                                        error = null
                                        centerClient.patchHarnessSettings(target, payload)
                                            .onSuccess { if (target == selectedHostId) { snapshot = it; saved() } }
                                            .onFailure { error = UiText.could_not_save_refresh_and_retry }
                                        saving = false
                                    }
                                }
                            },
                        )
                    }
                } }
                SettingsSectionHeader(UiText.node_runtime_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(UiText.node_portable, style = MaterialTheme.typography.bodyMedium)
                                Text(UiText.node_portable_hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Switch(
                                checked = currentBool("node", "portable", default = false),
                                enabled = !saving && !targetOffline,
                                onCheckedChange = { putEdit("node", "portable", it) },
                            )
                        }
                        settingField(
                            section = "node",
                            key = "idle_reap_sec",
                            label = UiText.node_idle_reap_sec,
                            placeholder = "0",
                            keyboardType = KeyboardType.Number,
                            onValueTransform = { raw -> raw.filter { it.isDigit() }.toIntOrNull() },
                        )
                        settingField(
                            section = "node",
                            key = "proxy",
                            label = UiText.node_proxy,
                            canClear = true,
                            placeholder = "http://127.0.0.1:7897",
                            keyboardType = KeyboardType.Uri,
                        )
                        settingField("node", "codex_home", UiText.node_codex_home)
                        settingField("node", "pdfimages", UiText.node_pdfimages)
                        settingField("node", "plugin_env_allowlist", UiText.node_plugin_env_allowlist, placeholder = "VAR_A, VAR_B")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(UiText.node_debug, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                            Switch(
                                checked = currentBool("node", "debug", default = false),
                                enabled = !saving && !targetOffline,
                                onCheckedChange = { putEdit("node", "debug", it) },
                            )
                        }
                    }
                }

                SettingsSectionHeader(UiText.harness_proxy_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        val hpActive = removableGroupHeader("harness_proxy", UiText.manage_harness_proxy) { enabled ->
                            if (!enabled) proxyUrlDraftKeys.clear()
                        }
                        if (hpActive) {
                            val hpKey = groupKey("harness_proxy")
                            HARNESS_PROXY_KEYS.forEach { target ->
                                val pendingMap = edits[hpKey]
                                val hasPending = pendingMap?.containsKey(target) == true
                                val effectiveVal = if (hasPending) pendingMap!![target] else origValue("harness_proxy", target)
                                val mode = when {
                                    proxyUrlDraftKeys[target] == true -> "url"
                                    effectiveVal == false -> "direct"
                                    effectiveVal is String || effectiveVal == true -> "url"
                                    else -> "inherit"
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(target, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                                    SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                                        val modes = listOf(
                                            "inherit" to UiText.proxy_inherit,
                                            "url" to UiText.proxy_url_mode,
                                            "direct" to UiText.proxy_direct,
                                        )
                                        modes.forEachIndexed { idx, (m, label) ->
                                            SegmentedButton(
                                                selected = mode == m,
                                                enabled = !saving && !targetOffline,
                                                onClick = {
                                                    when (m) {
                                                        "inherit" -> {
                                                            proxyUrlDraftKeys.remove(target)
                                                            setExplicitClear("harness_proxy", target, clear = true)
                                                        }
                                                        "direct" -> {
                                                            proxyUrlDraftKeys.remove(target)
                                                            putEdit("harness_proxy", target, false)
                                                        }
                                                        "url" -> {
                                                            val orig = origValue("harness_proxy", target)
                                                            if (orig is String || orig == true) {
                                                                proxyUrlDraftKeys.remove(target)
                                                                setExplicitClear("harness_proxy", target, clear = false)
                                                            } else {
                                                                setExplicitClear("harness_proxy", target, clear = false)
                                                                proxyUrlDraftKeys[target] = true
                                                            }
                                                        }
                                                    }
                                                },
                                                shape = SegmentedButtonDefaults.itemShape(index = idx, count = modes.size),
                                            ) { Text(label, maxLines = 1) }
                                        }
                                    }
                                    if (mode == "url") {
                                        settingField(
                                            section = "harness_proxy",
                                            key = target,
                                            label = target,
                                            canClear = true,
                                            placeholder = "http://127.0.0.1:7897",
                                            keyboardType = KeyboardType.Uri,
                                        )
                                    }
                                }
                            }
                            HorizontalDivider()
                            settingField("harness_proxy", "no_proxy", UiText.proxy_no_proxy, placeholder = "localhost, 127.0.0.1")
                        }
                    }
                }

                SettingsSectionHeader(UiText.live_browser_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (removableGroupHeader("live_browser", UiText.manage_live_browser)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(UiText.live_browser_enabled, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                Switch(
                                    checked = currentBool("live_browser", "enabled", default = false),
                                    enabled = !saving && !targetOffline,
                                    onCheckedChange = { putEdit("live_browser", "enabled", it) },
                                )
                            }
                        }
                    }
                }

                SettingsSectionHeader(UiText.shared_folders_settings)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        val shares = remember(snap, additions.keys.toList()) {
                            val existing = snap.groups.filter { it.section == "shares" }.mapNotNull { it.name }
                            val added = additions.keys.filter { it.startsWith("shares\u0000") }.map { it.substringAfter('\u0000') }
                            (existing + added).distinct()
                        }
                        val existingShareIds = remember(shares, deletions.keys.toList()) {
                            shares.filter { deletions[groupKey("shares", it)] != true }.toSet()
                        }
                        shares.forEach { shareId ->
                            val sk = groupKey("shares", shareId)
                            val exists = snap.group("shares", shareId) != null
                            val removed = deletions[sk] == true
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(shareId, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                    if (removed && exists) {
                                        TextButton(
                                            enabled = !saving && !targetOffline,
                                            onClick = { deletions.remove(sk); savedBanner = null },
                                        ) { Text(UiText.undo_removal) }
                                    } else {
                                        IconButton(
                                            enabled = !saving && !targetOffline,
                                            onClick = {
                                                if (additions.containsKey(sk)) {
                                                    additions.remove(sk)
                                                    edits.remove(sk)
                                                } else {
                                                    deletions[sk] = true
                                                }
                                                savedBanner = null
                                            },
                                        ) { Icon(Icons.Rounded.Delete, contentDescription = UiText.remove_share, tint = MaterialTheme.colorScheme.error) }
                                    }
                                }
                                if (!removed) {
                                    settingField("shares", "label", UiText.share_display_label, name = shareId)
                                    settingField("shares", "path", UiText.share_path_label, name = shareId)
                                }
                                HorizontalDivider()
                            }
                        }
                        OutlinedTextField(
                            value = newShareId,
                            enabled = !saving && !targetOffline,
                            onValueChange = { newShareId = it },
                            label = { Text(UiText.share_id_label) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = newShareLabel,
                            enabled = !saving && !targetOffline,
                            onValueChange = { newShareLabel = it },
                            label = { Text(UiText.share_display_label) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = newSharePath,
                            enabled = !saving && !targetOffline,
                            onValueChange = { newSharePath = it },
                            label = { Text(UiText.share_path_label) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Button(
                            enabled = !saving && !targetOffline && isValidShareDraft(newShareId, newSharePath, existingShareIds),
                            onClick = {
                                val id = newShareId.trim()
                                val sk = groupKey("shares", id)
                                additions[sk] = id
                                putEdit("shares", "path", newSharePath.trim(), id)
                                val label = newShareLabel.trim()
                                if (label.isNotEmpty()) putEdit("shares", "label", label, id)
                                newShareId = ""
                                newShareLabel = ""
                                newSharePath = ""
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(UiText.add_share)
                        }
                    }
                }
            }

            RemoteSettingsTab.ACCOUNTS -> {
                SettingsSectionHeader(UiText.claude_accounts)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            UiText.claude_accounts_hint,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        val accounts = remember(snap, additions.keys.toList()) {
                            val existing = snap.groups.filter { it.section == "accounts" }.mapNotNull { it.name }
                            val added = additions.keys.filter { it.startsWith("accounts\u0000") }.map { it.substringAfter('\u0000') }
                            (existing + added).distinct()
                        }
                        accounts.forEach { name ->
                            val ak = groupKey("accounts", name)
                            val exists = snap.group("accounts", name) != null
                            val removed = deletions[ak] == true
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (removed) {
                                    Text(name, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                    if (exists) {
                                        TextButton(
                                            enabled = !saving && !targetOffline,
                                            onClick = { deletions.remove(ak); savedBanner = null },
                                        ) { Text(UiText.undo_removal) }
                                    }
                                } else {
                                    OutlinedTextField(
                                        value = currentString("accounts", "oauth_token", name),
                                        enabled = !saving && !targetOffline,
                                        onValueChange = { putEdit("accounts", "oauth_token", it.ifBlank { null }, name) },
                                        label = { Text(UiText.oauth_token(name)) },
                                        placeholder = { Text(if (isConfiguredMasked("accounts", "oauth_token", name)) UiText.configured_leave_blank_to_keep_label else "") },
                                        visualTransformation = PasswordVisualTransformation(),
                                        singleLine = true,
                                        modifier = Modifier.weight(1f),
                                    )
                                    IconButton(
                                        enabled = !saving && !targetOffline,
                                        onClick = {
                                            if (additions.containsKey(ak)) {
                                                additions.remove(ak)
                                                edits.remove(ak)
                                            } else {
                                                deletions[ak] = true
                                            }
                                            savedBanner = null
                                        },
                                    ) { Icon(Icons.Rounded.Delete, contentDescription = UiText.remove_account, tint = MaterialTheme.colorScheme.error) }
                                }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = newAccount,
                                enabled = !saving && !targetOffline,
                                onValueChange = { newAccount = it },
                                placeholder = { Text(UiText.new_account_name) },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                enabled = !saving && !targetOffline &&
                                    CREDENTIAL_NAME_REGEX.matches(newAccount.trim()) &&
                                    newAccount.trim() !in accounts,
                                onClick = {
                                    val n = newAccount.trim()
                                    additions[groupKey("accounts", n)] = n
                                    newAccount = ""
                                    savedBanner = null
                                },
                            ) { Icon(Icons.Rounded.Add, contentDescription = UiText.add_account) }
                        }
                    }
                }
            }

            RemoteSettingsTab.PROVIDERS -> {
                SettingsSectionHeader(UiText.cursor_and_custom_providers)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        settingField("cursor", "api_key", UiText.cursor_api_key, isSecret = true, canClear = true)
                        Text(
                            UiText.provider_url_key_hint,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        HorizontalDivider()
                        val providers = remember(snap, additions.keys.toList()) {
                            val existing = snap.groups.filter { it.section == "providers" }.mapNotNull { it.name }
                            val added = additions.keys.filter { it.startsWith("providers\u0000") }.map { it.substringAfter('\u0000') }
                            (existing + added).distinct()
                        }
                        providers.forEach { name ->
                            val pk = groupKey("providers", name)
                            val exists = snap.group("providers", name) != null
                            val removed = deletions[pk] == true
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(name, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    if (removed && exists) {
                                        TextButton(
                                            enabled = !saving && !targetOffline,
                                            onClick = { deletions.remove(pk); savedBanner = null },
                                        ) { Text(UiText.undo_removal) }
                                    } else {
                                        IconButton(
                                            enabled = !saving && !targetOffline,
                                            onClick = {
                                                if (additions.containsKey(pk)) {
                                                    additions.remove(pk)
                                                    edits.remove(pk)
                                                } else {
                                                    deletions[pk] = true
                                                }
                                                savedBanner = null
                                            },
                                        ) { Icon(Icons.Rounded.Delete, contentDescription = UiText.remove_provider, tint = MaterialTheme.colorScheme.error) }
                                    }
                                }
                                if (!removed) {
                                    settingField("providers", "base_url", UiText.base_url, name = name, placeholder = "https://...", keyboardType = KeyboardType.Uri)
                                    settingField("providers", "api_key", UiText.api_key, name = name, isSecret = true)
                                }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = newProvider,
                                enabled = !saving && !targetOffline,
                                onValueChange = { newProvider = it },
                                placeholder = { Text(UiText.new_provider_name) },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                enabled = !saving && !targetOffline &&
                                    CREDENTIAL_NAME_REGEX.matches(newProvider.trim()) &&
                                    newProvider.trim() !in providers,
                                onClick = {
                                    val n = newProvider.trim()
                                    additions[groupKey("providers", n)] = n
                                    newProvider = ""
                                    savedBanner = null
                                },
                            ) { Icon(Icons.Rounded.Add, contentDescription = UiText.add_provider) }
                        }
                    }
                }
            }

            RemoteSettingsTab.BROWSER -> {
                SettingsSectionHeader(UiText.remote_browser)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    shape = BloomShape(24.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (removableGroupHeader("browser", UiText.enable_browser_connection)) {
                            Text(
                                UiText.browser_connection_hint,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            settingField("browser", "user_data_dir", UiText.user_data_directory)
                            settingField("browser", "socket", UiText.forwarded_socket)
                            settingField("browser", "ws_endpoint", UiText.websocket_endpoint, isSecret = true, canClear = true, placeholder = UiText.ws_or_wss)
                            settingField("browser", "token", UiText.endpoint_token, isSecret = true, canClear = true)
                            settingField("browser", "idle_timeout", UiText.idle_timeout, placeholder = "30m")
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(UiText.open_new_pages_in_background, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                                Switch(
                                    checked = currentBool("browser", "background_new_pages", default = true),
                                    enabled = !saving && !targetOffline,
                                    onCheckedChange = { putEdit("browser", "background_new_pages", it) },
                                )
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(UiText.redact_request_headers, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                                Switch(
                                    checked = currentBool("browser", "redact_network_headers", default = true),
                                    enabled = !saving && !targetOffline,
                                    onCheckedChange = { putEdit("browser", "redact_network_headers", it) },
                                )
                            }
                        }
                    }
                }
            }

            else -> Unit
        }

        when (picker) {
            "model" -> SelectionBottomSheet(
                title = UiText.default_model,
                options = modelOptions,
                selected = selectedModelId.ifEmpty { null },
                onSelect = { nextModel ->
                    putEdit("projects", "model", nextModel)
                    putEdit("projects", "effort", null)
                },
                onDismiss = { picker = null },
            )
            "effort" -> SelectionBottomSheet(
                title = UiText.reasoning_effort_label,
                options = effortOptions,
                selected = selectedEffort.ifEmpty { null },
                onSelect = { nextEffort -> putEdit("projects", "effort", nextEffort) },
                onDismiss = { picker = null },
            )
        }
    }

    if (dirty) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            TextButton(
                enabled = !saving,
                onClick = ::clearPending,
                modifier = Modifier.weight(1f),
            ) { Text(UiText.discard_changes) }
            Button(
                enabled = !saving && !targetOffline,
                onClick = ::save,
                modifier = Modifier.weight(2f),
            ) {
                Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (saving) UiText.saving else UiText.save_changes)
            }
        }
    }

    if (showSwitchConfirm) {
        AlertDialog(
            onDismissRequest = { showSwitchConfirm = false },
            title = { Text(UiText.discard_unsaved_settings_title) },
            text = { Text(UiText.discard_unsaved_settings_body) },
            confirmButton = {
                TextButton(onClick = {
                    showSwitchConfirm = false
                    switchTarget(pendingTargetHostId)
                }) { Text(UiText.discard, color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { showSwitchConfirm = false }) { Text(UiText.cancel) }
            },
        )
    }
}
