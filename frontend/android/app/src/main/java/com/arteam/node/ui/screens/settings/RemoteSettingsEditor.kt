package com.arteam.node.ui.screens.settings

import com.arteam.node.core.UiText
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
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Save
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import com.arteam.node.logic.CenterClient
import com.arteam.node.data.model.CenterUiState
import com.arteam.node.data.model.HostInfo
import com.arteam.node.data.model.RemoteSettingsGroup
import com.arteam.node.data.model.RemoteSettingsSnapshot
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsSectionHeader
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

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
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RemoteSettingsEditor(
    centerClient: CenterClient,
    centerState: CenterUiState,
    initialHostId: String?,
) {
    val scope = rememberCoroutineScope()
    val semantic = LocalSemanticColors.current
    var selectedHostId by remember { mutableStateOf(initialHostId) }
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
    val dirty = edits.values.any { it.isNotEmpty() } || deletions.values.any { it } || additions.isNotEmpty()

    val selectedHost: HostInfo? = selectedHostId?.let { centerState.hostById(it) }

    LaunchedEffect(selectedHostId, reloadTick) {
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

    fun currentString(section: String, key: String, name: String? = null): String {
        val k = groupKey(section, name)
        val pending = edits[k]
        if (pending != null && pending.containsKey(key)) {
            return (pending[key] ?: "").toString()
        }
        val orig = snapshot?.group(section, name)?.values?.get(key)
        return when (orig) {
            null, is Boolean -> ""
            else -> orig.toString()
        }
    }

    fun currentBool(section: String, key: String, default: Boolean = true, name: String? = null): Boolean {
        val k = groupKey(section, name)
        val pending = edits[k]
        if (pending != null && pending.containsKey(key)) {
            return (pending[key] as? Boolean) ?: default
        }
        return (snapshot?.group(section, name)?.values?.get(key) as? Boolean) ?: default
    }

    fun isConfiguredSecret(section: String, key: String, name: String? = null): Boolean =
        snapshot?.group(section, name)?.values?.get(key) == true

    fun putEdit(section: String, key: String, value: Any?, name: String? = null) {
        val k = groupKey(section, name)
        val map = edits.getOrPut(k) { LinkedHashMap() }
        val orig = snapshot?.group(section, name)?.values?.get(key)
        applyRemoteSettingEdit(map, key, value, orig)
        // Trigger Compose snapshot update
        edits[k] = LinkedHashMap(map)
        savedBanner = null
    }

    fun buildChanges(): JSONArray = buildRemoteSettingsChanges(edits, deletions, additions)

    fun save() {
        val snap = snapshot ?: return
        val changes = buildChanges()
        if (changes.length() == 0) return
        scope.launch {
            saving = true
            error = null
            centerClient.patchRemoteSettings(selectedHostId, snap.version, changes)
                .onSuccess {
                    snapshot = it
                    edits.clear()
                    deletions.clear()
                    additions.clear()
                    savedBanner = UiText.saved
                }
                .onFailure { error = it.message ?: UiText.could_not_save_refresh_and_retry }
            saving = false
        }
    }

    // Target selector chips (Center + online nodes)
    val onlineHosts = remember(centerState.hosts) { centerState.hosts.filter { it.connected } }
    if (onlineHosts.isNotEmpty()) {
        SettingsSectionHeader(UiText.configuration_target)
        FlowRow(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            FilterChip(
                selected = selectedHostId == null,
                onClick = { selectedHostId = null },
                label = { Text("Center") },
            )
            onlineHosts.forEach { host ->
                FilterChip(
                    selected = selectedHostId == host.id,
                    onClick = { selectedHostId = host.id },
                    label = { Text(host.label) },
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

    // Center-scoped fields
    if (selectedHostId == null) {
        SettingsSectionHeader(UiText.workspaces_and_storage)
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = BloomShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = currentString("workspace", "archive_after_days"),
                    onValueChange = { raw ->
                        val v = raw.filter { it.isDigit() }
                        putEdit("workspace", "archive_after_days", v.toIntOrNull())
                    },
                    label = { Text(UiText.auto_archive_after_days_0_disables) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = currentString("server", "remote_uploads_url"),
                    onValueChange = { putEdit("server", "remote_uploads_url", it.ifBlank { null }) },
                    label = { Text(UiText.remote_uploads_url_optional) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    } else {
        // Remote node: default model & effort
        val models = remember(selectedHost, centerState.models) {
            selectedHost?.availableModels(centerState.models) ?: centerState.models
        }
        val selectedModelId = currentString("projects", "model")
        val selectedModel = models.firstOrNull { it.id == selectedModelId }
        val selectedEffort = currentString("projects", "effort")

        SettingsSectionHeader(UiText.default_project_model)
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            shape = BloomShape(24.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(selectedHost?.label ?: selectedHostId.orEmpty(), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    TextButton(onClick = { centerClient.refreshModels(selectedHostId) }) {
                        Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(UiText.refresh_models)
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(
                        selected = selectedModelId.isEmpty(),
                        onClick = {
                            putEdit("projects", "model", null)
                            putEdit("projects", "effort", null)
                        },
                        label = { Text(UiText.system_default) },
                    )
                    models.take(16).forEach { m ->
                        FilterChip(
                            selected = selectedModelId == m.id,
                            onClick = {
                                putEdit("projects", "model", m.id)
                                putEdit("projects", "effort", null)
                            },
                            label = { Text(m.label) },
                        )
                    }
                }
                val efforts = selectedModel?.effortLevels.orEmpty()
                if (efforts.isNotEmpty() || selectedEffort.isNotEmpty()) {
                    Text(UiText.reasoning_effort, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            selected = selectedEffort.isEmpty(),
                            onClick = { putEdit("projects", "effort", null) },
                            label = { Text(UiText.model_default) },
                        )
                        (efforts + listOfNotNull(selectedEffort.takeIf { it.isNotEmpty() })).distinct().forEach { eff ->
                            FilterChip(
                                selected = selectedEffort == eff,
                                onClick = { putEdit("projects", "effort", eff) },
                                label = { Text(UiText.state(eff)) },
                            )
                        }
                    }
                }
            }
        }

        // Non-codexOnly nodes also expose Accounts, Providers & Browser settings
        if (selectedHost?.codexOnly != true) {
            SettingsSectionHeader(UiText.cursor_and_custom_providers)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = currentString("cursor", "api_key"),
                        onValueChange = { putEdit("cursor", "api_key", it.ifBlank { null }) },
                        label = { Text(UiText.cursor_api_key) },
                        placeholder = { Text(if (isConfiguredSecret("cursor", "api_key")) UiText.configured_leave_blank_to_keep else UiText.not_configured) },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    HorizontalDivider()
                    val providers = remember(snap, additions.keys.toList(), deletions.keys.toList()) {
                        val existing = snap.groups.filter { it.section == "providers" }.mapNotNull { it.name }
                        val added = additions.keys.filter { it.startsWith("providers\u0000") }.map { it.substringAfter('\u0000') }
                        (existing + added).distinct()
                    }
                    providers.forEach { name ->
                        val pk = groupKey("providers", name)
                        if (deletions[pk] != true) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(name, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    IconButton(onClick = {
                                        if (additions.containsKey(pk)) {
                                            additions.remove(pk)
                                            edits.remove(pk)
                                        } else {
                                            deletions[pk] = true
                                        }
                                    }) { Icon(Icons.Rounded.Delete, contentDescription = UiText.remove_provider, tint = MaterialTheme.colorScheme.error) }
                                }
                                OutlinedTextField(
                                    value = currentString("providers", "base_url", name),
                                    onValueChange = { putEdit("providers", "base_url", it.ifBlank { null }, name) },
                                    label = { Text(UiText.base_url) },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                OutlinedTextField(
                                    value = currentString("providers", "api_key", name),
                                    onValueChange = { putEdit("providers", "api_key", it.ifBlank { null }, name) },
                                    label = { Text(UiText.api_key) },
                                    placeholder = { Text(if (isConfiguredSecret("providers", "api_key", name)) UiText.configured_leave_blank_to_keep_label else "") },
                                    visualTransformation = PasswordVisualTransformation(),
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    }
                    var newProvider by remember { mutableStateOf("") }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = newProvider,
                            onValueChange = { newProvider = it },
                            placeholder = { Text(UiText.new_provider_name) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            enabled = newProvider.trim().matches(Regex("[\\w-]+")),
                            onClick = {
                                val n = newProvider.trim()
                                additions[groupKey("providers", n)] = n
                                newProvider = ""
                            },
                        ) { Icon(Icons.Rounded.Add, contentDescription = UiText.add_provider) }
                    }
                }
            }

            SettingsSectionHeader(UiText.claude_accounts)
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    val accounts = remember(snap, additions.keys.toList(), deletions.keys.toList()) {
                        val existing = snap.groups.filter { it.section == "accounts" }.mapNotNull { it.name }
                        val added = additions.keys.filter { it.startsWith("accounts\u0000") }.map { it.substringAfter('\u0000') }
                        (existing + added).distinct()
                    }
                    accounts.forEach { name ->
                        val ak = groupKey("accounts", name)
                        if (deletions[ak] != true) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = currentString("accounts", "oauth_token", name),
                                    onValueChange = { putEdit("accounts", "oauth_token", it.ifBlank { null }, name) },
                                    label = { Text(UiText.oauth_token(name)) },
                                    placeholder = { Text(if (isConfiguredSecret("accounts", "oauth_token", name)) UiText.configured_leave_blank_to_keep_label else "") },
                                    visualTransformation = PasswordVisualTransformation(),
                                    singleLine = true,
                                    modifier = Modifier.weight(1f),
                                )
                                IconButton(onClick = {
                                    if (additions.containsKey(ak)) {
                                        additions.remove(ak)
                                        edits.remove(ak)
                                    } else {
                                        deletions[ak] = true
                                    }
                                }) { Icon(Icons.Rounded.Delete, contentDescription = UiText.remove_account, tint = MaterialTheme.colorScheme.error) }
                            }
                        }
                    }
                    var newAcc by remember { mutableStateOf("") }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = newAcc,
                            onValueChange = { newAcc = it },
                            placeholder = { Text(UiText.new_account_name) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            enabled = newAcc.trim().matches(Regex("[\\w-]+")),
                            onClick = {
                                val n = newAcc.trim()
                                additions[groupKey("accounts", n)] = n
                                newAcc = ""
                            },
                        ) { Icon(Icons.Rounded.Add, contentDescription = UiText.add_account) }
                    }
                }
            }

            SettingsSectionHeader(UiText.remote_browser)
            val browserExists = snap.group("browser") != null
            val browserDeleted = deletions[groupKey("browser")] == true
            val browserActive = (browserExists || additions.containsKey(groupKey("browser"))) && !browserDeleted
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                shape = BloomShape(24.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(UiText.enable_browser_connection, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Switch(
                            checked = browserActive,
                            onCheckedChange = { enable ->
                                val bk = groupKey("browser")
                                if (enable) {
                                    deletions.remove(bk)
                                    if (!browserExists) additions[bk] = ""
                                } else {
                                    additions.remove(bk)
                                    edits.remove(bk)
                                    if (browserExists) deletions[bk] = true
                                }
                            },
                        )
                    }
                    if (browserActive) {
                        OutlinedTextField(
                            value = currentString("browser", "user_data_dir"),
                            onValueChange = { putEdit("browser", "user_data_dir", it.ifBlank { null }) },
                            label = { Text(UiText.user_data_directory) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = currentString("browser", "socket"),
                            onValueChange = { putEdit("browser", "socket", it.ifBlank { null }) },
                            label = { Text(UiText.forwarded_socket) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = currentString("browser", "ws_endpoint"),
                            onValueChange = { putEdit("browser", "ws_endpoint", it.ifBlank { null }) },
                            label = { Text(UiText.websocket_endpoint) },
                            placeholder = { Text(if (isConfiguredSecret("browser", "ws_endpoint")) UiText.configured_leave_blank_to_keep_label else UiText.ws_or_wss) },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = currentString("browser", "idle_timeout"),
                            onValueChange = { putEdit("browser", "idle_timeout", it.ifBlank { null }) },
                            label = { Text(UiText.idle_timeout) },
                            placeholder = { Text("30m") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(UiText.open_new_pages_in_background, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            Switch(
                                checked = currentBool("browser", "background_new_pages", default = true),
                                onCheckedChange = { putEdit("browser", "background_new_pages", it) },
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(UiText.redact_request_headers, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            Switch(
                                checked = currentBool("browser", "redact_network_headers", default = true),
                                onCheckedChange = { putEdit("browser", "redact_network_headers", it) },
                            )
                        }
                    }
                }
            }
        }
    }

    if (dirty) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            TextButton(
                enabled = !saving,
                onClick = {
                    edits.clear()
                    deletions.clear()
                    additions.clear()
                },
                modifier = Modifier.weight(1f),
            ) { Text(UiText.discard_changes) }
            Button(
                enabled = !saving,
                onClick = ::save,
                modifier = Modifier.weight(2f),
            ) {
                Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (saving) UiText.saving else UiText.save_changes)
            }
        }
    }
}
