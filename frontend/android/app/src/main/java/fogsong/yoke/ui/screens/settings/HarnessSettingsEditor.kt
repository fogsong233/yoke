@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package fogsong.yoke.ui.screens.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import fogsong.yoke.core.UiText
import fogsong.yoke.data.model.HarnessConfiguration
import fogsong.yoke.data.model.HarnessEdit
import fogsong.yoke.data.model.HarnessEntry
import fogsong.yoke.data.model.HarnessInstall
import fogsong.yoke.data.model.HarnessIssue
import fogsong.yoke.data.model.HarnessMode
import fogsong.yoke.data.model.HarnessProxy
import fogsong.yoke.data.model.HarnessSettings
import fogsong.yoke.data.model.HarnessSource
import kotlinx.coroutines.delay

@Composable
internal fun HarnessSettingsEditor(
    settings: HarnessSettings,
    version: String,
    busy: Boolean,
    editingBlocked: Boolean,
    onRefresh: () -> Unit,
    onEdit: (HarnessEdit, () -> Unit) -> Unit,
) {
    var selection by remember { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(false) }
    val selected = settings.entries.firstOrNull { it.id == selection } ?: settings.entries.firstOrNull()
    val installing = settings.entries.any { it.install == HarnessInstall.INSTALLING }
    LaunchedEffect(installing, editingBlocked) {
        while (installing && !editingBlocked) {
            delay(2000)
            onRefresh()
        }
    }
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = MaterialTheme.shapes.large,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(UiText.harness_settings, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                if (settings.editable) {
                    TextButton(enabled = !busy && !editingBlocked, onClick = { creating = !creating }) {
                        Text(if (creating) UiText.cancel else UiText.harness_add_acp)
                    }
                }
            }
            if (!settings.editable) Text(UiText.harness_read_only)
            if (!creating) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    settings.entries.forEach { entry ->
                        FilterChip(selected = selected?.id == entry.id, onClick = { selection = entry.id }, label = {
                            Text(entry.config.label.ifBlank { entry.id })
                        })
                    }
                }
            }
            key(version, creating, selected?.id) {
                if (creating || selected != null) {
                    HarnessFields(if (creating) null else selected, settings.editable && !busy && !editingBlocked, onEdit = {
                        onEdit(it) {
                            selection = it.id
                            if (creating && it is HarnessEdit.Save) creating = false
                        }
                    })
                }
            }
            TextButton(enabled = !busy && !editingBlocked, onClick = onRefresh) { Text(UiText.harness_probe) }
        }
    }
}

@Composable
private fun HarnessFields(entry: HarnessEntry?, editable: Boolean, onEdit: (HarnessEdit) -> Unit) {
    var id by remember { mutableStateOf(entry?.id.orEmpty()) }
    var mode by remember { mutableStateOf(entry?.mode ?: HarnessMode.CUSTOM) }
    var config by remember { mutableStateOf(entry?.config ?: HarnessConfiguration(acp = true)) }
    var env by remember { mutableStateOf("") }
    if (entry != null) Text(harnessStatusText(entry), style = MaterialTheme.typography.bodyMedium)
    val cursor = id == "cursor" && !config.acp
    if (entry == null) HarnessField(id, { id = it }, UiText.harness_id, editable)
    HarnessField(config.label, { config = config.copy(label = it) }, UiText.harness_label, editable)
    HarnessToggle(UiText.harness_enabled, config.enabled, editable) { config = config.copy(enabled = it) }
    if (!config.acp) {
        Text(UiText.harness_mode)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            HarnessMode.entries.filter { !cursor || it != HarnessMode.CUSTOM }.forEach { choice ->
                FilterChip(selected = mode == choice, enabled = editable, onClick = { mode = choice }, label = { Text(choice.label()) })
            }
        }
    }
    if (!cursor && mode != HarnessMode.MANAGED) {
        HarnessField(config.executable, { config = config.copy(executable = it) }, UiText.harness_executable, editable)
    }
    if (!cursor) HarnessField(config.args, { config = config.copy(args = it) }, UiText.harness_args, editable)
    if (config.acp) HarnessField(config.models, { config = config.copy(models = it) }, UiText.harness_models, editable)
    entry?.envKeys?.takeIf { it.isNotEmpty() }?.let { Text(it.joinToString(", ")) }
    HarnessField(env, { env = it }, UiText.harness_env, editable, multiline = true)
    Text(UiText.harness_proxy_settings)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        HarnessProxy.entries.forEach { choice ->
            val label = when (choice) {
                HarnessProxy.INHERIT -> UiText.harness_inherit
                HarnessProxy.DIRECT -> UiText.harness_direct
                HarnessProxy.URL -> UiText.harness_proxy_url
            }
            FilterChip(selected = config.proxy == choice, enabled = editable, onClick = { config = config.copy(proxy = choice) }, label = { Text(label) })
        }
    }
    if (config.proxy == HarnessProxy.URL) {
        HarnessField(config.proxyUrl, { config = config.copy(proxyUrl = it) }, UiText.harness_proxy_url, editable)
    }
    if (mode == HarnessMode.MANAGED) HarnessToggle(UiText.harness_auto_update, config.autoUpdate, editable) { config = config.copy(autoUpdate = it) }
    if (editable) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Button(onClick = { onEdit(HarnessEdit.Save(id.trim(), mode, config, env)) }) { Text(UiText.harness_save) }
        if (entry?.canInstall == true) TextButton(
            enabled = entry.install != HarnessInstall.INSTALLING && !(entry.source == HarnessSource.MANAGED && entry.available),
            onClick = { onEdit(HarnessEdit.Install(entry.id)) },
        ) { Text(UiText.harness_install) }
        if (entry?.config?.configured == true) TextButton(onClick = { onEdit(HarnessEdit.Remove(entry.id)) }) { Text(UiText.harness_remove) }
    }
}

@Composable
private fun HarnessField(value: String, onChange: (String) -> Unit, label: String, enabled: Boolean, multiline: Boolean = false) {
    OutlinedTextField(value, onChange, enabled = enabled, label = { Text(label) }, singleLine = !multiline, modifier = Modifier.fillMaxWidth())
}

@Composable
private fun HarnessToggle(label: String, checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked, onChange, enabled = enabled, modifier = Modifier.semantics { contentDescription = label })
    }
}

private fun HarnessMode.label(): String = when (this) {
    HarnessMode.AUTO -> UiText.harness_auto
    HarnessMode.SYSTEM -> UiText.harness_system
    HarnessMode.MANAGED -> UiText.harness_managed
    HarnessMode.CUSTOM -> UiText.harness_custom
}

private fun harnessStatusText(entry: HarnessEntry): String {
    val status = when (entry.install) {
        HarnessInstall.INSTALLING -> UiText.harness_installing
        HarnessInstall.FAILED -> UiText.harness_install_failed
        HarnessInstall.IDLE -> when (entry.issue) {
            HarnessIssue.DISABLED -> UiText.harness_disabled
            HarnessIssue.MISSING_EXECUTABLE -> UiText.harness_missing_executable
            HarnessIssue.MISSING_SDK -> UiText.harness_missing_sdk
            HarnessIssue.MISSING_MANAGED -> UiText.harness_missing_managed
            HarnessIssue.UNSUPPORTED_MANAGED -> UiText.harness_unsupported_managed
            HarnessIssue.INVALID_INSTALLATION -> UiText.harness_invalid_installation
            HarnessIssue.PROBE_FAILED -> UiText.harness_probe_failed
            null -> if (entry.available) UiText.harness_available else UiText.harness_probe_failed
        }
    }
    val source = when (entry.source) {
        HarnessSource.CONFIGURED -> UiText.harness_custom
        HarnessSource.SYSTEM -> UiText.harness_system
        HarnessSource.MANAGED -> UiText.harness_managed
        HarnessSource.ENVIRONMENT -> UiText.harness_legacy_environment
        HarnessSource.PACKAGE -> UiText.harness_package
        null -> null
    }
    return listOfNotNull(status, source, entry.version, entry.executable).joinToString(" · ")
}
