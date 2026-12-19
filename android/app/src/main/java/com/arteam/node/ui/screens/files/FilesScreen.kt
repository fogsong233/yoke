package com.arteam.node.ui.screens.files

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arteam.node.logic.CenterClient
import com.arteam.node.data.download.DownloadFileHelper
import com.arteam.node.data.model.FileViewResult
import com.arteam.node.data.model.GitChangedFile
import com.arteam.node.data.media.ImageLoader
import com.arteam.node.data.model.DirEntryItem
import com.arteam.node.data.model.WorkspaceInfo
import com.arteam.node.ui.components.MarkdownImageCard
import com.arteam.node.logic.markdown.SyntaxHighlighter
import com.arteam.node.ui.components.copyToClipboard
import com.arteam.node.ui.theme.LocalSemanticColors
import com.arteam.node.ui.components.PdfViewerPane

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FilesScreen(
    workspace: WorkspaceInfo,
    initialPath: String?,
    client: CenterClient,
    imageLoader: ImageLoader,
    onDownloadUrl: (String, String?) -> Unit,
    onBack: () -> Unit,
) {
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

    LaunchedEffect(workspace.id, currentPath, reloadTick) {
        viewModel.loadCurrentPath()
    }

    LaunchedEffect(tab, workspace.id, reloadTick) {
        if (tab == 1) viewModel.loadDiffList()
    }

    LaunchedEffect(selectedDiffFile, diffAgainst) {
        if (selectedDiffFile != null) viewModel.loadSelectedDiff()
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                navigationIcon = {
                    IconButton(onClick = {
                        if (!viewModel.navigateUp()) onBack()
                    }) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
                    }
                },
                title = {
                    Column {
                        Text(workspace.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            if (tab == 0) currentPath else selectedDiffFile?.path ?: "Git 变更",
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
                actions = {
                    if (tab == 0 && (isPdfPath || (fileResult != null && !fileResult!!.isDirectory && fileResult!!.error == null))) {
                        val rawUrl = client.rawFileUrl(workspace.id, currentPath)
                        if (rawUrl != null) {
                            IconButton(onClick = {
                                onDownloadUrl(rawUrl, currentPath.substringAfterLast('/'))
                                Toast.makeText(context, "已加入下载管理", Toast.LENGTH_SHORT).show()
                            }) {
                                Icon(Icons.Rounded.Download, contentDescription = "下载文件")
                            }
                        }
                        fileResult?.content?.let { code ->
                            IconButton(onClick = {
                                copyToClipboard(context, currentPath, code)
                                Toast.makeText(context, "已复制文件内容", Toast.LENGTH_SHORT).show()
                            }) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = "复制")
                            }
                        }
                    }
                    IconButton(onClick = { viewModel.refresh() }) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新")
                    }
                },
            )
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            PrimaryTabRow(selectedTabIndex = tab) {
                Tab(selected = tab == 0, onClick = { viewModel.selectTab(0) }, text = { Text("文件") })
                Tab(selected = tab == 1, onClick = { viewModel.selectTab(1) }, text = { Text("变更 (${diffFiles.size})") })
            }

            if (tab == 0) {
                // Breadcrumbs
                val parts = remember(currentPath) {
                    if (currentPath == ".") emptyList() else currentPath.split('/').filter { it.isNotBlank() }
                }
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    item {
                        AssistChip(onClick = { viewModel.openPath(".") }, label = { Text("根目录") })
                    }
                    items(parts.indices.toList()) { idx ->
                        val target = parts.take(idx + 1).joinToString("/")
                        AssistChip(onClick = { viewModel.openPath(target) }, label = { Text(parts[idx]) })
                    }
                }

                val res = fileResult
                when {
                    loadingFile -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    isPdfPath && pdfError != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(pdfError, color = MaterialTheme.colorScheme.error)
                    }
                    isPdfPath && pdfBytes != null -> PdfViewerPane(
                        pdfBytes = pdfBytes,
                        modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                    res?.error != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(res.error, color = MaterialTheme.colorScheme.error)
                    }
                    res?.isDirectory == true -> {
                        LazyColumn(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                            val sorted = res.entries.sortedWith(compareByDescending<DirEntryItem> { it.isDir }.thenBy { it.name.lowercase() })
                            items(sorted, key = { it.name }) { entry ->
                                ListItem(
                                    modifier = Modifier.clickable {
                                        viewModel.openPath(if (currentPath == ".") entry.name else "$currentPath/${entry.name}")
                                    },
                                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                                    leadingContent = {
                                        Icon(
                                            if (entry.isDir) Icons.Rounded.Folder else Icons.Rounded.Description,
                                            contentDescription = null,
                                            tint = if (entry.isDir) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    },
                                    headlineContent = { Text(entry.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                    supportingContent = if (!entry.isDir && entry.size > 0) {
                                        { Text(DownloadFileHelper.formatBytes(entry.size), style = MaterialTheme.typography.labelSmall) }
                                    } else null,
                                )
                                HorizontalDivider(modifier = Modifier.padding(start = 56.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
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
                            color = semantic.codeBackground,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            SelectionContainer {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .verticalScroll(rememberScrollState())
                                        .horizontalScroll(rememberScrollState())
                                        .padding(12.dp),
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
                            Text("二进制或不支持预览的文件，可点击右上角下载。", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            } else {
                // Changes / Diff tab
                when {
                    loadingDiff -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    selectedDiffFile != null -> {
                        val semantic = LocalSemanticColors.current
                        val highlighted = remember(diffContent, semantic.isDark) {
                            SyntaxHighlighter.highlight(diffContent.orEmpty(), "diff", semantic.isDark)
                        }
                        Surface(
                            color = semantic.codeBackground,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxSize().padding(12.dp),
                        ) {
                            SelectionContainer {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .verticalScroll(rememberScrollState())
                                        .horizontalScroll(rememberScrollState())
                                        .padding(12.dp),
                                ) {
                                    Text(highlighted, fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 18.sp, softWrap = false)
                                }
                            }
                        }
                    }
                    diffFiles.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text("工作区暂无未提交变更", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    else -> {
                        LazyColumn(contentPadding = PaddingValues(12.dp)) {
                            items(diffFiles, key = { "${it.status}:${it.path}" }) { f ->
                                val semantic = LocalSemanticColors.current
                                ListItem(
                                    modifier = Modifier.clickable { viewModel.selectDiffFile(f) },
                                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                                    leadingContent = {
                                        Text(
                                            f.statusLetter,
                                            fontFamily = FontFamily.Monospace,
                                            fontWeight = FontWeight.Bold,
                                            color = when (f.statusLetter) {
                                                "A", "U" -> semantic.diffAddText
                                                "D" -> semantic.diffRemoveText
                                                else -> MaterialTheme.colorScheme.primary
                                            },
                                        )
                                    },
                                    headlineContent = { Text(f.path, fontFamily = FontFamily.Monospace, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                                    trailingContent = {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            f.added?.takeIf { it > 0 }?.let { Text("+$it", color = semantic.diffAddText, fontFamily = FontFamily.Monospace, fontSize = 12.sp) }
                                            f.removed?.takeIf { it > 0 }?.let { Text("-$it", color = semantic.diffRemoveText, fontFamily = FontFamily.Monospace, fontSize = 12.sp) }
                                        }
                                    },
                                )
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                            }
                        }
                    }
                }
            }
        }
    }
}
