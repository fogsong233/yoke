package com.arteam.node.ui.panels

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import com.arteam.node.client.CenterClient
import com.arteam.node.client.DownloadFileHelper
import com.arteam.node.client.FileViewResult
import com.arteam.node.client.GitChangedFile
import com.arteam.node.client.ImageLoader
import com.arteam.node.client.WorkspaceInfo
import com.arteam.node.ui.markdown.MarkdownImageCard
import com.arteam.node.ui.markdown.SyntaxHighlighter
import com.arteam.node.ui.markdown.copyToClipboard
import com.arteam.node.ui.theme.LocalSemanticColors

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
    var tab by remember { mutableIntStateOf(0) }
    var currentPath by remember(workspace.id, initialPath) { mutableStateOf(initialPath?.substringBefore(':')?.trim().orEmpty().ifEmpty { "." }) }
    var fileResult by remember { mutableStateOf<FileViewResult?>(null) }
    var loadingFile by remember { mutableStateOf(false) }
    var reloadTick by remember { mutableIntStateOf(0) }

    var diffFiles by remember { mutableStateOf<List<GitChangedFile>>(emptyList()) }
    var diffAgainst by remember { mutableStateOf("") }
    var selectedDiffFile by remember { mutableStateOf<GitChangedFile?>(null) }
    var diffContent by remember { mutableStateOf<String?>(null) }
    var loadingDiff by remember { mutableStateOf(false) }
    var pdfBytes by remember(workspace.id, currentPath) { mutableStateOf<ByteArray?>(null) }
    var pdfError by remember(workspace.id, currentPath) { mutableStateOf<String?>(null) }
    val isPdfPath = remember(currentPath) { currentPath.endsWith(".pdf", ignoreCase = true) }

    LaunchedEffect(workspace.id, currentPath, reloadTick) {
        if (isPdfPath) {
            loadingFile = true
            pdfError = null
            val url = client.rawFileUrl(workspace.id, currentPath)
            if (url != null) {
                client.fetchRawBytes(url)
                    .onSuccess { pdfBytes = it }
                    .onFailure { pdfError = it.message ?: "无法加载 PDF" }
            } else {
                pdfError = "未配置 Center 地址"
            }
            loadingFile = false
        } else {
            loadingFile = true
            fileResult = client.fetchFile(workspace.id, currentPath, isProject = false)
            loadingFile = false
        }
    }

    LaunchedEffect(tab, workspace.id, reloadTick) {
        if (tab == 1) {
            loadingDiff = true
            client.fetchDiffList(workspace.id).onSuccess {
                diffAgainst = it.against
                diffFiles = it.files
            }
            loadingDiff = false
        }
    }

    LaunchedEffect(selectedDiffFile, diffAgainst) {
        val file = selectedDiffFile ?: return@LaunchedEffect
        loadingDiff = true
        diffContent = client.fetchFileDiff(workspace.id, file, diffAgainst).getOrNull()
        loadingDiff = false
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                navigationIcon = {
                    IconButton(onClick = {
                        when {
                            tab == 1 && selectedDiffFile != null -> {
                                selectedDiffFile = null
                                diffContent = null
                            }
                            tab == 0 && currentPath != "." && '/' in currentPath -> {
                                currentPath = currentPath.substringBeforeLast('/').ifEmpty { "." }
                            }
                            tab == 0 && currentPath != "." -> currentPath = "."
                            else -> onBack()
                        }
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
                    IconButton(onClick = { reloadTick++ }) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "刷新")
                    }
                },
            )
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            PrimaryTabRow(selectedTabIndex = tab) {
                Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text("文件") })
                Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text("变更 (${diffFiles.size})") })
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
                        AssistChip(onClick = { currentPath = "." }, label = { Text("根目录") })
                    }
                    items(parts.indices.toList()) { idx ->
                        val target = parts.take(idx + 1).joinToString("/")
                        AssistChip(onClick = { currentPath = target }, label = { Text(parts[idx]) })
                    }
                }

                val res = fileResult
                when {
                    loadingFile -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    isPdfPath && pdfError != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(pdfError!!, color = MaterialTheme.colorScheme.error)
                    }
                    isPdfPath && pdfBytes != null -> PdfViewerPane(
                        pdfBytes = pdfBytes!!,
                        modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                    res?.error != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(res.error, color = MaterialTheme.colorScheme.error)
                    }
                    res?.isDirectory == true -> {
                        LazyColumn(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                            val sorted = res.entries.sortedWith(compareByDescending<com.arteam.node.client.DirEntryItem> { it.isDir }.thenBy { it.name.lowercase() })
                            items(sorted, key = { it.name }) { entry ->
                                ListItem(
                                    modifier = Modifier.clickable {
                                        currentPath = if (currentPath == ".") entry.name else "$currentPath/${entry.name}"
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
                                    modifier = Modifier.clickable { selectedDiffFile = f },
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
