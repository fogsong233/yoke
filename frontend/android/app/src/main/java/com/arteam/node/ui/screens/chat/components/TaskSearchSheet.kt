package com.arteam.node.ui.screens.chat.components

import com.arteam.node.core.UiText
import com.arteam.node.ui.components.bloomSheetScroll
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.ui.graphics.asImageBitmap
import com.arteam.node.ui.components.ImageLightboxDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import com.arteam.node.ui.theme.BloomShape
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
    onRetry: (List<SearchTarget>) -> Unit,
    onOpen: (SharedFile) -> Unit,
    onDismiss: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val search = state.taskSearch
    val hosts = state.hosts.filter { it.connected }
    var agent by remember { mutableStateOf(workspace.agents.singleOrNull()?.id) }
    val picks = remember { mutableStateMapOf<String, SharedFolder>() }
    var selected by remember(search?.requestId) { mutableStateOf<Pair<String, SearchFile>?>(null) }
    ModalBottomSheet(
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        onDismissRequest = onDismiss, containerColor = bloom.soft,
        shape = BloomShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = { BloomSheetDragHandle() },
    ) {
        Column(Modifier.fillMaxWidth().bloomSheetScroll().padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(UiText.file_search, style = MaterialTheme.typography.titleLarge, color = bloom.ink)
            if (search == null) {
                Text(UiText.searchScope, color = bloom.dim)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    workspace.agents.forEach { a ->
                        BloomSelectPill(a.name, agent == a.id) { agent = a.id }
                    }
                }
                if (hosts.none { it.shares.isNotEmpty() }) Text(UiText.no_shared_folders_online, color = bloom.dim)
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
                    BloomSelectPill(UiText.remove_unavailable_folder(folder.label), true) { picks.remove(id) }
                }
                Button(
                    enabled = state.connected && picks.isNotEmpty() && stale.isEmpty() && workspace.agents.any { it.id == agent },
                    onClick = { agent?.let { id -> onGrant(workspace.id, id, picks.map { SearchTarget(it.key, it.value) }) } },
                ) { Text(UiText.allow_once) }
            } else {
                Text(when (search.state) {
                    "ready" -> UiText.one_search_allowed_next_turn
                    "searching" -> UiText.searching
                    "done" -> UiText.search_complete
                    else -> UiText.requesting_permission
                }, color = bloom.ink)
                BloomSelectPill(if (search.state == "done") UiText.dismiss_results else UiText.revoke_permission, false) {
                    onCancel()
                    onDismiss()
                }
                if (search.retryTargets.isNotEmpty()) {
                    val available = search.availableRetries(hosts)
                    val chosen = remember(search.requestId) {
                        mutableStateMapOf<String, SharedFolder>().apply {
                            search.retryTargets.forEach { put(it.device, it.folder) }
                        }
                    }
                    val enabled = state.connected && search.pdf !in listOf("sending", "extracting") &&
                        workspace.agents.any { it.id == search.agentId }
                    Text(UiText.retry_missing_devices_allow_one_search_next, color = bloom.dim)
                    search.retryTargets.forEach { original ->
                        val host = state.hosts.find { it.id == original.device }
                        val live = state.connected && host?.connected == true
                        val folders = if (live) host?.shares.orEmpty() else emptyList()
                        val current = folders.find { it.id == original.folder.id }
                        val status = when {
                            !live -> UiText.offline
                            current == null -> UiText.folder_unavailable
                            current.version != original.folder.version -> UiText.version_changed
                            else -> UiText.online_label
                        }
                        Text("${host?.label ?: original.device} · ${original.folder.label} · $status",
                            color = if (original in available) bloom.dim else bloom.error)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            val picked = chosen[original.device]
                            if (picked != null && picked !in folders) {
                                BloomSelectPill(UiText.remove_label(picked.label, picked.version), true) {
                                    chosen.remove(original.device)
                                }
                            }
                            folders.forEach { folder ->
                                BloomSelectPill("${folder.label} · ${folder.version}", picked == folder) {
                                    if (picked == folder) chosen.remove(original.device)
                                    else chosen[original.device] = folder
                                }
                            }
                        }
                    }
                    val selection = chosen.map { SearchTarget(it.key, it.value) }
                    Button(onClick = { onRetry(selection) },
                        enabled = enabled && search.acceptsRetry(selection, hosts)) { Text(UiText.allow_selected_once) }
                    if (available.isNotEmpty() && enabled) {
                        BloomSelectPill(UiText.retry_all_available(available.size), false) { onRetry(available) }
                    }
                }
                search.pdf?.let {
                    val label = when {
                        search.partial -> UiText.partial_extraction
                        it == "done" && search.images.isEmpty() -> UiText.no_embedded_images
                        it == "done" -> UiText.images_ready
                        else -> it
                    }
                    Text("PDF · $label", color = bloom.dim)
                }
                if (search.images.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        itemsIndexed(search.images) { index, data -> ExtractedImage(data, index + 1) }
                    }
                }
                val selection = selected
                if (selection != null) {
                    val (device, file) = selection
                    val destinations = hosts.filter { it.type == "remote" && it.pdfImages && it.id != device }
                    var destination by remember(selection) { mutableStateOf<String?>(null) }
                    var read by remember(selection) { mutableStateOf(false) }
                    var extract by remember(selection) { mutableStateOf(false) }
                    Text(UiText.bytes(device, file.path, file.size), color = bloom.ink)
                    destinations.forEach { h ->
                        BloomSelectPill(h.label, h.id == destination) { destination = h.id }
                    }
                    BloomSelectPill(UiText.allow_reading_and_sending_this_pdf, read) { read = !read }
                    BloomSelectPill(UiText.allow_image_extraction_on_the_selected_device, extract) { extract = !extract }
                    Button(
                        enabled = state.connected && read && extract && destinations.any { it.id == destination },
                        onClick = {
                            destination?.let { onExtract(device, file.revision, it) }
                            selected = null
                        },
                    ) { Text(UiText.extract_images) }
                    BloomSelectPill(UiText.cancel, false) { selected = null }
                } else search.runs.forEach { run ->
                    val source = hosts.find { it.id == run.device }
                    Text("${source?.label ?: run.device} · ${UiText.state(run.status)}" + if (run.partial) UiText.partial else "", color = bloom.ink)
                    run.files.forEach { file ->
                        val target = search.targets.find { it.device == run.device }
                        val live = target != null && source != null && target.folder in source.shares && state.connected
                        Surface(
                            enabled = live, onClick = { target?.let { onOpen(SharedFile(it, file)) } },
                            shape = BloomShape(16.dp), color = bloom.pane,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.padding(12.dp)) {
                                Text(file.path, color = if (live) bloom.accent else bloom.mute)
                                Text(UiText.bytes_label(file.size) + java.text.DateFormat.getDateTimeInstance()
                                    .format(java.util.Date(file.modified)), color = bloom.dim)
                            }
                        }
                        if (live && source?.type == "remote" && search.canExtract(run.device, file.revision) &&
                            hosts.any { it.id != source.id && it.pdfImages && it.type == "remote" }
                        ) {
                            BloomSelectPill(UiText.extract_images_label, false) { selected = run.device to file }
                        }
                    }
                }
            }
        }
    }
}

internal fun decodeExtractedImage(data: String): Bitmap? = runCatching {
    val bytes = Base64.decode(data, Base64.DEFAULT)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    require(options.outWidth > 0 && options.outHeight > 0)
    options.inJustDecodeBounds = false
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > 1600) {
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}.getOrNull()

@Composable
private fun ExtractedImage(data: String, number: Int) {
    val bloom = LocalBloomColors.current
    var bitmap by remember(data) { mutableStateOf<Bitmap?>(null) }
    var loaded by remember(data) { mutableStateOf(false) }
    var enlarged by remember(data) { mutableStateOf(false) }
    LaunchedEffect(data) {
        bitmap = withContext(Dispatchers.Default) { decodeExtractedImage(data) }
        loaded = true
    }
    val image = bitmap
    if (image == null) {
        Text(if (loaded) UiText.cannot_preview_image(number) else UiText.loading_label, color = bloom.dim)
    } else {
        Image(image.asImageBitmap(), UiText.image_label(number), Modifier.size(152.dp).clickable { enlarged = true })
        if (enlarged) ImageLightboxDialog(image, UiText.image_label(number), null) { enlarged = false }
    }
}
