package com.arteam.node.ui.screens.chat.components

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.arteam.node.data.model.*
import com.arteam.node.ui.components.BloomSelectPill
import com.arteam.node.ui.theme.LocalBloomColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun TaskSearchSheet(
    workspace: WorkspaceInfo,
    state: CenterUiState,
    onGrant: (String, String, List<SearchTarget>) -> Unit,
    onCancel: () -> Unit,
    onExtract: (String, String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val search = state.taskSearch
    val hosts = state.hosts.filter { it.connected }
    var agent by remember { mutableStateOf(workspace.agents.singleOrNull()?.id) }
    val picks = remember { mutableStateMapOf<String, SharedFolder>() }
    var selected by remember(search?.requestId) { mutableStateOf<Pair<String, SearchFile>?>(null) }
    ModalBottomSheet(
        onDismissRequest = onDismiss, containerColor = bloom.soft,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("File search", style = MaterialTheme.typography.titleLarge, color = bloom.ink)
            if (search == null) {
                Text("Allow one search next turn, valid for up to 5 minutes. The agent receives relative paths, sizes and modification times. Choose one folder per device, up to four devices.", color = bloom.dim)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    workspace.agents.forEach { a ->
                        BloomSelectPill(a.name, agent == a.id) { agent = a.id }
                    }
                }
                if (hosts.none { it.shares.isNotEmpty() }) Text("No shared folders online.", color = bloom.dim)
                hosts.filter { it.shares.isNotEmpty() }.forEach { h ->
                    Text(h.label, color = bloom.ink)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        h.shares.forEach { folder ->
                            val checked = picks[h.id] == folder
                            BloomSelectPill(folder.label, checked) {
                                if (checked) picks.remove(h.id)
                                else if (picks.size < 4 || picks.containsKey(h.id)) picks[h.id] = folder
                            }
                        }
                    }
                }
                val stale = picks.filter { (id, folder) -> hosts.none { it.id == id && folder in it.shares } }
                stale.forEach { (id, folder) ->
                    BloomSelectPill("Remove unavailable folder · ${folder.label}", true) { picks.remove(id) }
                }
                Button(
                    enabled = state.connected && picks.isNotEmpty() && stale.isEmpty() && workspace.agents.any { it.id == agent },
                    onClick = { agent?.let { id -> onGrant(workspace.id, id, picks.map { SearchTarget(it.key, it.value) }) } },
                ) { Text("Allow once") }
            } else {
                Text(when (search.state) {
                    "ready" -> "One search allowed next turn"
                    "searching" -> "Searching…"
                    "done" -> "Search complete"
                    else -> "Requesting permission…"
                }, color = bloom.ink)
                BloomSelectPill(if (search.state == "done") "Dismiss results" else "Revoke permission", false) {
                    onCancel()
                    onDismiss()
                }
                search.pdf?.let { Text("PDF · $it", color = bloom.dim) }
                val selection = selected
                if (selection != null) {
                    val (device, file) = selection
                    val destinations = hosts.filter { it.type == "remote" && it.pdfImages && it.id != device }
                    var destination by remember(selection) { mutableStateOf<String?>(null) }
                    var read by remember(selection) { mutableStateOf(false) }
                    var extract by remember(selection) { mutableStateOf(false) }
                    Text("$device · ${file.path} · ${file.size} bytes", color = bloom.ink)
                    destinations.forEach { h ->
                        BloomSelectPill(h.label, h.id == destination) { destination = h.id }
                    }
                    BloomSelectPill("Allow reading and sending this PDF", read) { read = !read }
                    BloomSelectPill("Allow image extraction on the selected device", extract) { extract = !extract }
                    Button(
                        enabled = state.connected && read && extract && destinations.any { it.id == destination },
                        onClick = {
                            destination?.let { onExtract(device, file.revision, it) }
                            selected = null
                        },
                    ) { Text("Extract images") }
                    BloomSelectPill("Cancel", false) { selected = null }
                } else search.runs.forEach { run ->
                    val source = hosts.find { it.id == run.device }
                    Text("${source?.label ?: run.device} · ${run.status}" + if (run.partial) " · partial" else "", color = bloom.ink)
                    run.files.forEach { file ->
                        Text("${file.path} · ${file.size} bytes", color = bloom.dim)
                        if (source?.type == "remote" && file.path.endsWith(".pdf", true) &&
                            file.size in 1L..67_108_864L && search.state == "done" &&
                            search.pdf !in listOf("sending", "extracting") &&
                            hosts.any { it.id != source.id && it.pdfImages && it.type == "remote" }
                        ) {
                            BloomSelectPill("Extract images…", false) { selected = run.device to file }
                        }
                    }
                }
            }
        }
    }
}
