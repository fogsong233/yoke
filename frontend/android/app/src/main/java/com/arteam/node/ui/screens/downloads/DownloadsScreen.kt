package com.arteam.node.ui.screens.downloads

import com.arteam.node.core.UiText
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import com.arteam.node.ui.theme.BloomShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.FolderZip
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arteam.node.data.download.DownloadEntry
import com.arteam.node.data.download.DownloadFileHelper
import com.arteam.node.data.download.DownloadStatus
import com.arteam.node.data.download.DownloadStore
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.SettingsIconBadge
import com.arteam.node.ui.theme.StatusPill
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private enum class DownloadFilter(private val display: () -> String) {
    ALL({ UiText.all_label }),
    ACTIVE({ UiText.downloading }),
    DONE({ UiText.completed }),
    FAILED({ UiText.pending_label });

    val label get() = display()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DownloadsScreen(
    store: DownloadStore,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val entries by store.entries.collectAsState()
    var filter by remember { mutableStateOf(DownloadFilter.ALL) }
    var confirmClear by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<DownloadEntry?>(null) }

    val filtered = remember(entries, filter) {
        when (filter) {
            DownloadFilter.ALL -> entries
            DownloadFilter.ACTIVE -> entries.filter { it.isActive }
            DownloadFilter.DONE -> entries.filter { it.status == DownloadStatus.COMPLETED }
            DownloadFilter.FAILED -> entries.filter {
                it.status == DownloadStatus.FAILED || it.status == DownloadStatus.PAUSED || it.status == DownloadStatus.CANCELLED
            }
        }
    }
    val completedBytes = remember(entries) { store.totalCompletedBytes() }
    val activeCount = remember(entries) { entries.count { it.isActive } }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = UiText.back)
                    }
                },
                title = { Text(UiText.downloads, fontWeight = FontWeight.SemiBold) },
                actions = {
                    if (entries.any { !it.isActive }) {
                        IconButton(onClick = { confirmClear = true }) {
                            Icon(Icons.Rounded.DeleteSweep, contentDescription = UiText.clear_history)
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // Summary banner
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                shape = BloomShape(20.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    SettingsIconBadge(
                        icon = Icons.Rounded.DownloadDone,
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = UiText.entries(entries.size) + if (activeCount > 0) UiText.active(activeCount) else "",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = UiText.completed_files_use_downloads_yoke(DownloadFileHelper.formatBytes(completedBytes)),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(DownloadFilter.entries) { item ->
                    FilterChip(
                        selected = filter == item,
                        onClick = { filter = item },
                        label = { Text(item.label) },
                    )
                }
            }

            if (filtered.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            Icons.Rounded.DownloadDone,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                            modifier = Modifier.size(48.dp),
                        )
                        Text(
                            text = if (entries.isEmpty()) UiText.no_downloads_yet else UiText.no_entries_match_this_filter,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(filtered, key = { it.id }) { entry ->
                        DownloadItemCard(
                            entry = entry,
                            onPause = { store.pause(entry.id) },
                            onResumeOrRetry = { store.retry(entry.id) },
                            onCancel = { store.cancel(entry.id) },
                            onOpen = {
                                val intent = store.buildOpenIntent(entry)
                                if (intent != null) {
                                    runCatching { context.startActivity(intent) }.onFailure {
                                        Toast.makeText(context, UiText.no_app_can_open_this_file, Toast.LENGTH_SHORT).show()
                                    }
                                } else {
                                    Toast.makeText(context, UiText.file_missing_or_moved, Toast.LENGTH_SHORT).show()
                                }
                            },
                            onShare = {
                                val intent = store.buildShareIntent(entry)
                                if (intent != null) {
                                    runCatching { context.startActivity(intent) }
                                }
                            },
                            onDelete = { pendingDelete = entry },
                        )
                    }
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text(UiText.clear_finished_downloads) },
            text = { Text(UiText.saved_files_will_stay_on_your_device) },
            confirmButton = {
                TextButton(onClick = {
                    store.clearFinished(deleteFiles = false)
                    confirmClear = false
                }) { Text(UiText.clear_history) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) { Text(UiText.cancel) }
            },
        )
    }

    pendingDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text(UiText.remove_download) },
            text = { Text(UiText.also_delete_the_local_file(target.fileName)) },
            confirmButton = {
                TextButton(onClick = {
                    store.delete(target.id, deleteFile = true)
                    pendingDelete = null
                }) { Text(UiText.remove_entry_and_file, color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = {
                        store.delete(target.id, deleteFile = false)
                        pendingDelete = null
                    }) { Text(UiText.remove_entry_only) }
                    TextButton(onClick = { pendingDelete = null }) { Text(UiText.cancel) }
                }
            },
        )
    }
}

@Composable
private fun DownloadItemCard(
    entry: DownloadEntry,
    onPause: () -> Unit,
    onResumeOrRetry: () -> Unit,
    onCancel: () -> Unit,
    onOpen: () -> Unit,
    onShare: () -> Unit,
    onDelete: () -> Unit,
) {
    val semantic = LocalSemanticColors.current
    val icon = when {
        entry.mimeType.startsWith("image/") -> Icons.Rounded.Image
        entry.mimeType == "application/pdf" || entry.mimeType.startsWith("text/markdown") -> Icons.Rounded.Description
        entry.mimeType.contains("zip") || entry.mimeType.contains("tar") || entry.mimeType.contains("gzip") -> Icons.Rounded.FolderZip
        entry.mimeType.contains("json") || entry.mimeType.contains("javascript") -> Icons.Rounded.Code
        else -> Icons.AutoMirrored.Rounded.InsertDriveFile
    }
    val (pillBg, pillFg) = when (entry.status) {
        DownloadStatus.COMPLETED -> semantic.successContainer to semantic.success
        DownloadStatus.DOWNLOADING, DownloadStatus.QUEUED -> MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
        DownloadStatus.PAUSED -> semantic.warningBg to semantic.warningAccent
        DownloadStatus.FAILED, DownloadStatus.CANCELLED -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
    }

    Surface(
        shape = BloomShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                SettingsIconBadge(icon)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = entry.fileName,
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val meta = buildList {
                        if (entry.totalBytes > 0L) {
                            add("${DownloadFileHelper.formatBytes(entry.downloadedBytes)} / ${DownloadFileHelper.formatBytes(entry.totalBytes)}")
                        } else if (entry.downloadedBytes > 0L) {
                            add(DownloadFileHelper.formatBytes(entry.downloadedBytes))
                        }
                        if (entry.sourceLabel.isNotBlank()) add(entry.sourceLabel)
                        add(SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(entry.createdAt)))
                    }.joinToString(" · ")
                    Text(
                        text = meta,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                StatusPill(entry.status.label, pillBg, pillFg)
            }

            if (entry.isActive) {
                val p = entry.progress
                if (p != null) LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth())
                else LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }

            entry.error?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when (entry.status) {
                    DownloadStatus.DOWNLOADING -> {
                        IconButton(onClick = onPause) { Icon(Icons.Rounded.Pause, contentDescription = UiText.pause) }
                        IconButton(onClick = onCancel) { Icon(Icons.Rounded.Close, contentDescription = UiText.cancel) }
                    }
                    DownloadStatus.QUEUED -> {
                        IconButton(onClick = onCancel) { Icon(Icons.Rounded.Close, contentDescription = UiText.cancel) }
                    }
                    DownloadStatus.PAUSED -> {
                        if (!entry.url.startsWith("local://")) {
                            IconButton(onClick = onResumeOrRetry) { Icon(Icons.Rounded.PlayArrow, contentDescription = UiText.resume) }
                        }
                        IconButton(onClick = onDelete) { Icon(Icons.Rounded.Delete, contentDescription = UiText.delete) }
                    }
                    DownloadStatus.FAILED, DownloadStatus.CANCELLED -> {
                        if (!entry.url.startsWith("local://")) {
                            IconButton(onClick = onResumeOrRetry) { Icon(Icons.Rounded.Refresh, contentDescription = UiText.retry) }
                        }
                        IconButton(onClick = onDelete) { Icon(Icons.Rounded.Delete, contentDescription = UiText.delete) }
                    }
                    DownloadStatus.COMPLETED -> {
                        IconButton(onClick = onOpen) { Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = UiText.label_open) }
                        IconButton(onClick = onShare) { Icon(Icons.Rounded.Share, contentDescription = UiText.share) }
                        IconButton(onClick = onDelete) { Icon(Icons.Rounded.Delete, contentDescription = UiText.delete) }
                    }
                }
            }
        }
    }
}
