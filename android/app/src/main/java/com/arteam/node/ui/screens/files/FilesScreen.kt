package com.arteam.node.ui.screens.files

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.data.download.DownloadFileHelper
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.DirEntryItem
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.logic.CenterClient
import com.arteam.node.logic.markdown.SyntaxHighlighter
import com.arteam.node.ui.components.MarkdownImageCard
import com.arteam.node.ui.components.PdfViewerPane
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.screens.board.BloomSegmentTab
import com.arteam.node.ui.theme.LocalBloomColors
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.theme.bloomSplicedShape

@Composable
internal fun FilesScreen(
    workspace: WorkspaceInfo,
    initialPath: String?,
    client: CenterClient,
    imageLoader: ImageLoader,
    onDownloadUrl: (String, String?) -> Unit,
    onBack: () -> Unit,
) {
    val bloom = LocalBloomColors.current
    val context = LocalContext.current
    val viewModel = remember(workspace.id, initialPath) { FilesViewModel(workspace.id, initialPath, client) }
    val ui by viewModel.state.collectAsState()
    val tab = ui.tab
    val currentPath = ui.currentPath
    val fileResult = ui.fileResult
    val loadingFile = ui.loadingFile
    val reloadTick = ui.reloadTick
    val diffFiles = ui.diffFiles
    val diffAgainst = ui.diffAgainst
    val selectedDiffFile = ui.selectedDiffFile
    val diffContent = ui.diffContent
    val loadingDiff = ui.loadingDiff
    val pdfBytes = ui.pdfBytes
    val pdfError = ui.pdfError
    val isPdfPath = ui.isPdfPath

    LaunchedEffect(workspace.id, currentPath, reloadTick) { viewModel.loadCurrentPath() }
    LaunchedEffect(tab, workspace.id, reloadTick) { if (tab == 1) viewModel.loadDiffList() }
    LaunchedEffect(selectedDiffFile, diffAgainst) { if (selectedDiffFile != null) viewModel.loadSelectedDiff() }

    Column(modifier = Modifier.fillMaxSize().background(bloom.bg).navigationBarsPadding()) {
        // Bloom Panel Header
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Surface(
                onClick = { if (!viewModel.navigateUp()) onBack() },
                shape = CircleShape,
                color = bloom.pane,
                modifier = Modifier.size(44.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回", tint = bloom.ink, modifier = Modifier.size(20.dp))
                }
            }
            Column(Modifier.weight(1f)) {
                Text(workspace.name, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, color = bloom.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    if (tab == 0) currentPath else selectedDiffFile?.path ?: "Git 变更",
                    fontSize = 11.5.sp,
                    fontFamily = FontFamily.Monospace,
                    color = bloom.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (tab == 0 && (isPdfPath || (fileResult != null && !fileResult.isDirectory && fileResult.error == null))) {
                val rawUrl = client.rawFileUrl(workspace.id, currentPath)
                if (rawUrl != null) {
                    Surface(
                        onClick = {
                            onDownloadUrl(rawUrl, currentPath.substringAfterLast('/'))
                            Toast.makeText(context, "已加入下载管理", Toast.LENGTH_SHORT).show()
                        },
                        shape = CircleShape,
                        color = bloom.pane,
                        modifier = Modifier.size(40.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Download, contentDescription = "下载文件", tint = bloom.ink, modifier = Modifier.size(19.dp))
                        }
                    }
                }
                fileResult?.content?.let { code ->
                    Surface(
                        onClick = {
                            copyToClipboard(context, currentPath, code)
                            Toast.makeText(context, "已复制文件内容", Toast.LENGTH_SHORT).show()
                        },
                        shape = CircleShape,
                        color = bloom.pane,
                        modifier = Modifier.size(40.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.ContentCopy, contentDescription = "复制", tint = bloom.ink, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
            Surface(onClick = { viewModel.refresh() }, shape = CircleShape, color = bloom.pane, modifier = Modifier.size(40.dp)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "刷新", tint = bloom.ink, modifier = Modifier.size(19.dp))
                }
            }
        }

        // Bloom Pill Switcher
        Surface(
            shape = CircleShape,
            color = bloom.soft,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        ) {
            Row(modifier = Modifier.padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                BloomSegmentTab("文件", tab == 0, Modifier.weight(1f)) { viewModel.selectTab(0) }
                BloomSegmentTab("变更 (${diffFiles.size})", tab == 1, Modifier.weight(1f)) { viewModel.selectTab(1) }
            }
        }

        if (tab == 0) {
            val parts = remember(currentPath) {
                if (currentPath == ".") emptyList() else currentPath.split('/').filter { it.isNotBlank() }
            }
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                item {
                    Surface(onClick = { viewModel.openPath(".") }, shape = CircleShape, color = if (parts.isEmpty()) bloom.sel else bloom.pane) {
                        Text("根目录", style = MaterialTheme.typography.labelMedium, color = if (parts.isEmpty()) bloom.selink else bloom.ink, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                    }
                }
                items(parts.indices.toList()) { idx ->
                    val target = parts.take(idx + 1).joinToString("/")
                    val last = idx == parts.lastIndex
                    Surface(onClick = { viewModel.openPath(target) }, shape = CircleShape, color = if (last) bloom.sel else bloom.pane) {
                        Text(parts[idx], style = MaterialTheme.typography.labelMedium, color = if (last) bloom.selink else bloom.ink, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                    }
                }
            }

            val res = fileResult
            when {
                loadingFile -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = bloom.accent) }
                isPdfPath && pdfError != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text(pdfError, color = bloom.error)
                }
                isPdfPath && pdfBytes != null -> PdfViewerPane(
                    pdfBytes = pdfBytes,
                    modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp),
                )
                res?.error != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text(res.error, color = bloom.error)
                }
                res?.isDirectory == true -> {
                    val sorted = remember(res.entries) {
                        res.entries.sortedWith(compareByDescending<DirEntryItem> { it.isDir }.thenBy { it.name.lowercase() })
                    }
                    LazyColumn(
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        itemsIndexed(sorted, key = { _, it -> it.name }) { idx, entry ->
                            Surface(
                                onClick = {
                                    viewModel.openPath(if (currentPath == ".") entry.name else "$currentPath/${entry.name}")
                                },
                                shape = bloomSplicedShape(idx, sorted.size, outer = 22.dp, inner = 5.dp),
                                color = bloom.pane,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Icon(
                                        if (entry.isDir) Icons.Rounded.Folder else Icons.Rounded.Description,
                                        contentDescription = null,
                                        tint = if (entry.isDir) bloom.accent else bloom.dim,
                                        modifier = Modifier.size(20.dp),
                                    )
                                    Text(
                                        entry.name,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = bloom.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (!entry.isDir && entry.size > 0) {
                                        Text(DownloadFileHelper.formatBytes(entry.size), style = MaterialTheme.typography.labelSmall, color = bloom.mute)
                                    }
                                }
                            }
                        }
                    }
                }
                res?.isImage == true -> {
                    val rawUrl = client.rawFileUrl(workspace.id, currentPath)
                    if (rawUrl != null) {
                        Box(Modifier.fillMaxSize().padding(16.dp)) {
                            MarkdownImageCard(currentPath.substringAfterLast('/'), rawUrl, imageLoader, onDownloadUrl)
                        }
                    }
                }
                res?.content != null -> {
                    val ext = currentPath.substringAfterLast('.', "")
                    val semantic = LocalSemanticColors.current
                    val highlighted = remember(res.content, ext, semantic.isDark) {
                        SyntaxHighlighter.highlight(res.content, ext, semantic.isDark)
                    }
                    Surface(
                        color = bloom.pane,
                        shape = RoundedCornerShape(24.dp),
                        modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp, vertical = 8.dp),
                    ) {
                        SelectionContainer {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .verticalScroll(rememberScrollState())
                                    .horizontalScroll(rememberScrollState())
                                    .padding(14.dp),
                            ) {
                                Text(
                                    text = highlighted,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.sp,
                                    lineHeight = 18.sp,
                                    softWrap = false,
                                )
                            }
                        }
                    }
                }
                else -> {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text("二进制或不支持预览的文件，可点击右上角下载。", color = bloom.dim)
                    }
                }
            }
        } else {
            when {
                loadingDiff -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = bloom.accent) }
                selectedDiffFile != null -> {
                    val semantic = LocalSemanticColors.current
                    val highlighted = remember(diffContent, semantic.isDark) {
                        SyntaxHighlighter.highlight(diffContent.orEmpty(), "diff", semantic.isDark)
                    }
                    Surface(
                        color = bloom.pane,
                        shape = RoundedCornerShape(24.dp),
                        modifier = Modifier.fillMaxSize().padding(14.dp),
                    ) {
                        SelectionContainer {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .verticalScroll(rememberScrollState())
                                    .horizontalScroll(rememberScrollState())
                                    .padding(14.dp),
                            ) {
                                Text(highlighted, fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 18.sp, softWrap = false)
                            }
                        }
                    }
                }
                diffFiles.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("工作区暂无未提交变更", color = bloom.dim)
                }
                else -> {
                    LazyColumn(
                        contentPadding = PaddingValues(14.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        itemsIndexed(diffFiles, key = { _, f -> "${f.status}:${f.path}" }) { idx, f ->
                            val semantic = LocalSemanticColors.current
                            Surface(
                                onClick = { viewModel.selectDiffFile(f) },
                                shape = bloomSplicedShape(idx, diffFiles.size, outer = 22.dp, inner = 5.dp),
                                color = bloom.pane,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text(
                                        f.statusLetter,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.Bold,
                                        color = when (f.statusLetter) {
                                            "A", "U" -> semantic.diffAddText
                                            "D" -> semantic.diffRemoveText
                                            else -> bloom.accent
                                        },
                                    )
                                    Text(
                                        f.path,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 13.sp,
                                        color = bloom.ink,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        f.added?.takeIf { it > 0 }?.let { Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 12.sp) }
                                        f.removed?.takeIf { it > 0 }?.let { Text("-$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 12.sp) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
